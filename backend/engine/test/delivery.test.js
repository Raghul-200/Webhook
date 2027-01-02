import { tlsReceiver } from './tls.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import express from 'express';
import {
  createWebhookHandler,
  verifySignature,
  verifyWebhook,
} from '../../reference/hookbridge.mjs';
import { open } from '../src/db.js';
import { stage, activate } from '../src/security.js';
import { transport, publicIP, destinationURL } from '../src/egress.js';
import { worker, signedHeaders } from '../src/worker.js';
import { fixture, eventConfig, destinationConfig, proof, rejects } from './fixture.js';

test('real TLS receiver, post-send crash recovery, stale fencing, two secrets and exactly one consumer effect', async (t) => {
  const f = await fixture(t);
  const { keys, db, client, admin, now } = f;
  const { eventTypeId } = await admin.registerEvent(eventConfig);
  const { destinationId } = await admin.registerDestination(destinationConfig);
  const { secret } = await stage(db, keys, 'A', destinationId);
  await activate(db, 'A', destinationId);
  const accepted = [secret];
  const consumer = await open({ searchPath: f.searchPath });
  f.cleanup.push(() => consumer.close());
  await consumer.run('CREATE TABLE effects ("eventId" TEXT PRIMARY KEY, n INTEGER)');
  const effects = async () => (await consumer.one('SELECT count(*) n FROM effects')).n;
  const seen = [];
  let fail = true;
  const receiver = express();
  const handle = createWebhookHandler({
    secrets: accepted,
    processOnce: async ({ payload }) => {
      if (fail) throw new Error('consumer unavailable');
      await consumer.tx(() =>
        consumer.run('INSERT OR IGNORE INTO effects VALUES(?,?)', payload.eventId, payload.data.n),
      );
    },
  });
  receiver.post(
    '/receive',
    express.raw({ type: 'application/json', limit: '256kb' }),
    (req, res) => {
      if (!req.headers['x-hookbridge-signature'])
        return res.set('X-HookBridge-Proof', proof(secret, req.body)).status(200).end();
      seen.push({ headers: req.headers, rawBody: req.body });
      return handle(req, res);
    },
  );

  const send = await tlsReceiver(t, f.dir, receiver);
  const opts = { send, now, random: () => 0.5 };
  const runner = worker(db, keys, opts);
  await admin.verifyDestination(destinationId);
  await runner.verify();
  await admin.createSubscription({ eventTypeId, destinationId });
  const { eventId } = await client.publish('paid.v1', { n: 42, unicode: '₹' });
  const [{ deliveryId }] = (await client.getDeliveries(eventId)).items;
  await runner.deliver();
  assert.equal(await effects(), 0);
  assert.equal((await client.getDeliveryAttempts(deliveryId)).items[0].httpStatus, 503);
  fail = false;
  f.clock += 1000;
  const crashed = await open({ searchPath: f.searchPath });
  const first = worker(crashed, keys, opts);
  const job = await first.claim();
  assert.equal(await runner.claim(), undefined);
  const response = await first.dispatch(job);
  await crashed.close(); // Discard ACK without finalizing the lease.
  assert.equal(response.status, 204);
  assert.equal(await effects(), 1);
  const { secret: next } = await stage(db, keys, 'A', destinationId);
  accepted.unshift(next);
  await activate(db, 'A', destinationId);
  f.clock = job.leaseUntil + 1;
  const restart = worker(db, keys, opts);
  await restart.recover();
  f.clock += 2000;
  const replacement = await restart.claim();
  assert.equal(replacement.deliveryId, job.deliveryId);
  assert.notEqual(replacement.lease, job.lease);
  assert.equal(await runner.finish(job, response), false);
  assert.equal(await restart.finish(replacement, await restart.dispatch(replacement)), true);
  assert.equal((await client.getDeliveries(eventId)).items[0].status, 'delivered');
  assert.equal(await effects(), 1);
  assert.deepEqual(seen[1].rawBody, seen[2].rawBody);
  assert.notEqual(
    seen[1].headers['x-hookbridge-timestamp'],
    seen[2].headers['x-hookbridge-timestamp'],
  );
  assert.equal(verifyWebhook({ ...seen[1], secrets: secret }).payload.eventId, eventId);
  assert.equal(verifyWebhook({ ...seen[2], secrets: next }).payload.eventId, eventId);
  assert.throws(() => verifyWebhook({ ...seen[2], secrets: secret }));
  const history = await db.all('SELECT * FROM attempts ORDER BY attemptNumber');
  assert.deepEqual(
    history.map((a) => a.errorCategory),
    ['http_failure', 'lease_expired', null],
  );
  await assert.rejects(db.run("UPDATE attempts SET outcome='changed'"));
  const { deliveryId: manual } = await admin.replayDelivery(
    deliveryId,
    'verify receiver',
    'replay',
  );
  await restart.deliver();
  assert.equal(await effects(), 1);
  assert.equal(seen.at(-1).headers['x-hookbridge-delivery-id'], manual);
  assert.equal((await db.one('SELECT count(*) n FROM attempts WHERE deliveryId=?', deliveryId)).n, 3);
});

test('retry hints, jitter, filter, exhaustion, permanent HTTP error and missing ACK', async (t) => {
  const f = await fixture(t);
  const { client, admin, db, keys, now } = f;
  const { eventTypeId, destinationId } = await f.setup(
    { maxAttempts: 3, baseMs: 100, capMs: 200 },
    { n: 1 },
  );
  await rejects(
    admin.createSubscription({ eventTypeId, destinationId, filter: { n: { $gt: 0 } } }),
    400,
  );
  await rejects(
    admin.createSubscription({ eventTypeId, destinationId, retryPolicy: { maxAttempts: 99 } }),
    400,
  );
  const skip = await client.publish('paid.v1', { n: 2 });
  assert.deepEqual((await client.getDeliveries(skip.eventId)).items, []);
  const { eventId } = await client.publish('paid.v1', { n: 1 });
  const [{ deliveryId }] = (await client.getDeliveries(eventId)).items;
  f.clock = Math.ceil(f.clock / 1000) * 1000;
  const responses = [
    { status: 429, retryAfter: '2' },
    { status: 503, retryAfter: new Date(f.clock + 5000).toUTCString() },
    { status: 200 },
    { status: 401 },
    { status: 408 },
  ];
  const runner = worker(db, keys, { now, random: () => 0.5, send: async () => responses.shift() });
  await runner.deliver();
  assert.equal(await runner.deliver(), false);
  const state = async () => db.one('SELECT * FROM deliveries WHERE deliveryId=?', deliveryId);
  assert.equal((await state()).due, f.clock + 2000);
  f.clock += 2000;
  await runner.deliver();
  assert.equal((await state()).due, f.clock + 3000);
  f.clock += 3000;
  await runner.deliver();
  assert.equal((await state()).status, 'dead_letter');
  assert.equal((await state()).attemptCount, 3);
  assert.equal(
    (await db.one('SELECT errorCategory FROM attempts WHERE attemptNumber=3')).errorCategory,
    'missing_ack',
  );
  const page1 = await client.getDeliveryAttempts(deliveryId);
  assert.equal(
    (await client.getDeliveryAttempts(deliveryId, page1.nextCursor)).items[0].attemptNumber,
    2,
  );
  await admin.replayDelivery(deliveryId, 'retry');
  await runner.deliver();
  assert.equal(
    (await db.one('SELECT status FROM deliveries WHERE replayOf IS NOT NULL')).status,
    'dead_letter',
  );
  await admin.replayDelivery(deliveryId, 'retry again');
  await runner.deliver();
  assert.equal(
    (await db.one("SELECT due FROM deliveries WHERE status='retry_scheduled'")).due,
    f.clock + 50,
  );
});

test('SDK rejects byte, ID, timestamp changes and correctly signed stale/future deliveries', () => {
  const secret = randomBytes(32).toString('hex');
  const rawBody = Buffer.from('{"data":{},"eventId":"evt","event":"ok"}');
  const sign = (time) => {
    const h = signedHeaders(secret, 'del', rawBody, time);
    return {
      rawBody,
      secrets: secret,
      deliveryId: 'del',
      signature: h['X-HookBridge-Signature'],
      timestamp: h['X-HookBridge-Timestamp'],
    };
  };
  const now = Date.now(),
    good = sign(now);
  assert.ok(verifySignature(good));
  for (const changed of [
    { rawBody: Buffer.concat([rawBody, Buffer.from(' ')]) },
    { deliveryId: 'x' },
    { timestamp: String(Number(good.timestamp) - 1) },
    sign(now - 305000),
    sign(now + 305000),
  ])
    assert.equal(verifySignature({ ...good, ...changed }), false);
});

test('SSRF rejects reserved addresses, mixed DNS responses, disallowed hosts and rebinding on retry', async (t) => {
  for (const addr of [
    '0.0.0.0',
    '127.1.2.3',
    '10.0.0.1',
    '192.168.0.1',
    '169.254.169.254',
    '198.18.0.1',
    '192.0.2.1',
    '100.64.0.1',
    '224.0.0.1',
    '240.0.0.1',
    '::ffff:127.0.0.1',
    '::1',
    'fe80::1',
    'fc00::1',
    '2001:db8::1',
    '64:ff9b::a00:1',
    '3fff::1',
    '2002:7f00:1::',
  ])
    assert.equal(publicIP(addr), false, addr);
  assert.ok(publicIP('2606:4700:4700::1111'));
  for (const url of [
    'http://hooks.example',
    'https://127.0.0.1',
    'https://2130706433',
    'https://[::1]',
    'https://user:pass@hooks.example',
    'https://hooks.example/#',
    'https://hooks.example:0',
    'https://hooks.example:65536',
    'https://@hooks.example',
  ])
    assert.throws(() => destinationURL(url));
  const dest = { ...destinationConfig, timeoutMs: 5000 };
  const body = Buffer.from('{}');
  let connects = 0,
    lookups = 0;
  const send = transport(
    'hooks.example',
    async () => (++lookups === 1 ? ['1.1.1.1'] : ['1.1.1.1', '10.0.0.1']),
    (options, cb) => {
      connects++;
      assert.equal(options.hostname, '1.1.1.1');
      return {
        on() {},
        end() {
          cb({ statusCode: 302, headers: { location: 'http://127.0.0.1/' }, destroy() {} });
        },
      };
    },
  );
  await assert.rejects(send({ ...dest, url: 'https://no.example' }, body));
  assert.equal((await send(dest, body)).status, 302);
  await assert.rejects(send(dest, body));
  const f = await fixture(t);
  const { db, keys, admin, client, now } = f;
  const d = await admin.registerDestination({
    ...destinationConfig,
    url: 'https://hooks.example/other',
  });
  await stage(db, keys, 'A', d.destinationId);
  await activate(db, 'A', d.destinationId);
  await admin.verifyDestination(d.destinationId);
  const runner = worker(db, keys, { now, send });
  await runner.verify();
  assert.equal((await db.one('SELECT status FROM destinations')).status, 'failed');
  await f.setup();
  await client.publish('paid.v1', { n: 1 });
  await runner.deliver();
  assert.equal((await db.one('SELECT errorCategory FROM attempts')).errorCategory, 'blocked');
  assert.equal(connects, 1);
});
