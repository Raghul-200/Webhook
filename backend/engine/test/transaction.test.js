import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, eventConfig, rejects } from './fixture.js';
import { worker } from '../src/worker.js';

test('routing failure rolls back the event, outbox and receipt together and allows a clean retry', async (t) => {
  const f = await fixture(t);
  await f.setup();
  const { db, client, admin } = f;
  const publish = () => client.publish('paid.v1', { n: 5 }, { idempotencyKey: 'retry-after-outage' });
  await db.run(`CREATE OR REPLACE FUNCTION test_outage() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic failure'; END; $$`);
  await db.run('CREATE TRIGGER outage BEFORE INSERT ON deliveries FOR EACH ROW EXECUTE FUNCTION test_outage()');
  await rejects(publish(), 503);
  for (const table of ['events', 'receipts', 'deliveries'])
    assert.equal((await db.one('SELECT count(*) n FROM ' + table)).n, 0);
  await db.run('DROP TRIGGER outage ON deliveries');
  await db.run('DROP FUNCTION test_outage()');
  const receipt = await publish();
  assert.deepEqual(await publish(), receipt);
  const [original] = (await client.getDeliveries(receipt.eventId)).items;
  const attempts = await Promise.all(
    Array.from({ length: 10 }, () => admin.replayDelivery(original.deliveryId, 'recover', 'race')),
  );
  assert.equal(new Set(attempts.map((d) => d.deliveryId)).size, 1);
  assert.equal((await db.one('SELECT count(*) n FROM deliveries')).n, 2);
});

test('catalog validation, complete body boundary, timeout and final lease exhaustion', async (t) => {
  const f = await fixture(t);
  const { admin, client, db, now, keys } = f;
  await rejects(admin.registerEvent({ ...eventConfig, schema: { type: 'invalid' } }), 400);
  await rejects(
    admin.registerEvent({ ...eventConfig, schema: { $ref: 'https://private.example/schema' } }),
    400,
  );
  await f.setup({ maxAttempts: 2 });
  await rejects(client.publish('paid.v1', { n: 'x' }), 422);
  const payload = JSON.stringify({ event: 'paid.v1', data: { n: 7 } });
  const exactly = payload.padEnd(262144, ' ');
  const headers = { 'idempotency-key': 'exact' };
  assert.equal((await f.raw('events', exactly + ' ', f.pub.apiKey, headers)).status, 413);
  assert.equal((await f.raw('events', exactly, f.pub.apiKey, headers)).status, 202);
  const runner = worker(db, keys, {
    now,
    send: async () => {
      throw new DOMException('Timeout', 'TimeoutError');
    },
  });
  await runner.deliver();
  assert.equal((await db.one('SELECT errorCategory FROM attempts')).errorCategory, 'timeout');
  f.clock += 2000;
  const abandoned = await runner.claim();
  f.clock = abandoned.leaseUntil;
  await runner.recover();
  assert.equal((await db.one('SELECT status FROM deliveries')).status, 'dead_letter');
  assert.equal(await runner.claim(), undefined);
  assert.equal(await runner.finish(abandoned, { status: 204 }), false);
});
