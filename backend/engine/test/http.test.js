import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { once } from 'node:events';
import { Webhook, WebhookAdmin } from '../../reference/hookbridge.mjs';
import { stage, activate, rotate, revoke, issue } from '../src/security.js';
import { worker } from '../src/worker.js';
import { fixture, eventConfig, destinationConfig, workflowConfig, rejects, proof } from './fixture.js';

test('16 SDK methods use exact paths, bodies, credentials and direct responses', async (t) => {
  const f = await fixture(t);
  const { client, admin, calls, db, keys } = f;
  const root = '/v1/projects/A';
  async function call(promise, method, url, status, body, key) {
    const result = await promise;
    const token = url.startsWith(root) || url.endsWith('/replay') ? f.mgmt : f.pub;
    assert.deepEqual(calls.pop(), {
      method,
      url,
      status,
      body,
      key,
      authorization: 'Bearer ' + token.apiKey,
    });
    assert.ok(result && !('data' in result));
    return result;
  }
  const get = (p, path) => call(p, 'GET', path, 200);
  const post = (p, ...args) => call(p, 'POST', ...args);
  assert.deepEqual(await get(client.healthCheck(), '/v1/health/live'), { status: 'ok' });
  const { eventTypeId } = await post(
    admin.registerEvent(eventConfig),
    root + '/event-types',
    201,
    eventConfig,
  );
  await admin.registerEvent({ ...eventConfig, name: 'done.v1', producerServiceId: 'Shop' });
  const d = await post(admin.registerDestination(destinationConfig), root + '/destinations', 201, {
    ...destinationConfig,
    timeoutMs: 5000,
  });
  const { destinationId } = d;
  assert.equal(d.status, 'pending');
  const { secret } = await stage(db, keys, 'A', destinationId);
  await activate(db, 'A', destinationId);
  assert.ok(!(await db.one('SELECT currentKey FROM destinations')).currentKey.includes(secret));
  const verify = () => admin.verifyDestination(destinationId);
  const pending = await post(verify(), root + '/destinations/' + destinationId + '/verify', 202, {});
  assert.equal(pending.status, 'pending');
  const sub = { eventTypeId, destinationId };
  await rejects(admin.createSubscription(sub), 409);
  await worker(db, keys, { now: f.now, send: async () => ({ status: 202 }) }).verify();
  await rejects(admin.createSubscription(sub), 409);
  await verify();
  await worker(db, keys, {
    now: f.now,
    send: async (d, b) => ({ status: 200, proof: proof(secret, b) }),
  }).verify();
  assert.equal(
    (await post(admin.createSubscription(sub), root + '/subscriptions', 201, sub)).status,
    'active',
  );
  const { workflowId } = await post(
    admin.createWorkflow(workflowConfig),
    root + '/workflows',
    201,
    workflowConfig,
  );
  const version = await post(
    admin.publishWorkflow(workflowId),
    root + '/workflows/' + workflowId + '/publish',
    200,
    {},
  );
  assert.equal(
    (await get(admin.listWorkflows(), root + '/workflows')).items[0].versionId,
    version.versionId,
  );
  const opts = { correlationId: 'a b', idempotencyKey: 'uno' };
  const envelope = { event: 'paid.v1', data: { n: 1 }, correlationId: 'a b', causationId: null };
  const receipt = await post(
    client.publish('paid.v1', { n: 1 }, opts),
    '/v1/events',
    202,
    envelope,
    'uno',
  );
  const { eventId } = receipt;
  assert.deepEqual(receipt, { eventId, status: 'accepted' });
  const events = [{ ...envelope, idempotencyKey: 'uno' }];
  assert.deepEqual(
    (await post(client.publishBatch(events), '/v1/events/batch', 200, { events })).results,
    [{ ...receipt, idempotencyKey: 'uno' }],
  );
  assert.equal(
    (await get(client.getEventStatus(eventId), '/v1/events/' + eventId)).routingStatus,
    'routed',
  );
  const {
    items: [{ deliveryId }],
  } = await get(client.getDeliveries(eventId), '/v1/deliveries?eventId=' + eventId);
  const path = '/v1/deliveries/' + deliveryId;
  assert.deepEqual(await get(client.getDeliveryAttempts(deliveryId), path + '/attempts'), {
    items: [],
    nextCursor: null,
  });
  const replay = await post(
    admin.replayDelivery(deliveryId, 'reason', 'k'),
    path + '/replay',
    202,
    { reason: 'reason' },
    'k',
  );
  assert.notEqual(replay.deliveryId, deliveryId);
  assert.deepEqual(await admin.replayDelivery(deliveryId, 'reason', 'k'), replay);
  await rejects(admin.replayDelivery(deliveryId, 'other', 'k'), 409);
  const first = await client.getDeliveries(eventId);
  assert.ok(first.nextCursor);
  const last = await client.getDeliveries(eventId, first.nextCursor);
  assert.equal(last.items[0].deliveryId, replay.deliveryId);
  assert.equal(last.nextCursor, null);
  const instances = await get(
    admin.listInstances({ correlationId: 'a b', status: 'running' }),
    root + '/workflow-instances?correlationId=a+b&status=running',
  );
  const { instanceId } = instances.items[0];
  assert.deepEqual(
    await get(admin.getInstance(instanceId), root + '/workflow-instances/' + instanceId),
    instances.items[0],
  );
});

test('lost committed replies, batch partial failures, fingerprints and multi-connection contention', async (t) => {
  const f = await fixture(t);
  await f.setup();
  const sdk = new Webhook({ ...f.config, apiKey: f.pub.apiKey, maxRetries: 2 });
  f.drop = 1;
  const first = await sdk.publish('paid.v1', { n: 1, z: 2 }, { idempotencyKey: 'a' });
  const good = { event: 'paid.v1', data: { z: 2, n: 1 }, idempotencyKey: 'a' };
  const items = [good, { ...good, idempotencyKey: 'b' }, { ...good, idempotencyKey: 'c', data: {} }];
  f.drop = 1;
  const batch = await sdk.publishBatch(items);
  assert.equal(batch.results[0].eventId, first.eventId);
  assert.equal(batch.results[2].httpStatus, 422);
  assert.deepEqual(await sdk.publishBatch(items), batch);
  await rejects(sdk.publish('paid.v1', { n: 2 }, { idempotencyKey: 'a' }), 409);
  assert.equal((await sdk.publishBatch([{ ...good, data: { n: 2 } }])).results[0].httpStatus, 409);
  assert.equal((await f.raw('events/batch', { events: [good, good] })).status, 400);
  assert.equal((await f.raw('events/batch', { events: [] })).status, 400);
  assert.equal((await f.raw('events/batch', { events: Array(101).fill(good) })).status, 400);
  // A second Node isolate owns a separate Express server and SQLite connection.
  const source = `import {parentPort,workerData} from 'node:worker_threads';
    import {open} from '${new URL('../src/db.js', import.meta.url)}';
    import {createApp} from '${new URL('../src/app.js', import.meta.url)}';
    const db=await open({searchPath:workerData});
    const s=createApp(db).listen(0,'127.0.0.1',()=>parentPort.postMessage(s.address().port));
    parentPort.once('message',()=>s.close(()=>void db.close()));`;
  const thread = new Worker(new URL('data:text/javascript,' + encodeURIComponent(source)), {
    workerData: f.searchPath,
  });
  t.after(async () => {
    if (thread.threadId !== -1) await thread.terminate();
  });
  const [port] = await once(thread, 'message');
  const other = new Webhook({ ...f.config, baseURL: 'http://127.0.0.1:' + port, apiKey: f.pub.apiKey });
  const results = await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      (i % 2 ? other : sdk).publish('paid.v1', { n: 42 }, { idempotencyKey: 'race' }),
    ),
  );
  assert.equal(new Set(results.map((r) => r.eventId)).size, 1);
  thread.postMessage('stop');
  await once(thread, 'exit');
  for (const table of ['events', 'receipts', 'deliveries'])
    assert.equal((await f.db.one('SELECT count(*) AS n FROM ' + table)).n, 3);
});

test('authorization, project boundaries, malformed JSON, size and segment checks', async (t) => {
  const f = await fixture(t);
  const { eventTypeId, destinationId } = await f.setup();
  const { eventId } = await f.client.publish('paid.v1', { n: 1 }, { idempotencyKey: 'same' });
  const [{ deliveryId }] = (await f.client.getDeliveries(eventId)).items;
  const b = await f.clients('B');
  await b.admin.registerEvent(eventConfig);
  assert.notEqual(
    (await b.client.publish('paid.v1', { n: 1 }, { idempotencyKey: 'same' })).eventId,
    eventId,
  );
  await rejects(b.client.getEventStatus(eventId), 404);
  await rejects(b.client.getDeliveries(eventId), 404);
  await rejects(b.client.getDeliveryAttempts(deliveryId), 404);
  await rejects(b.admin.replayDelivery(deliveryId, 'reason'), 404);
  await rejects(b.admin.verifyDestination(destinationId), 404);
  await rejects(b.admin.createSubscription({ eventTypeId, destinationId }), 404);
  await rejects(
    new WebhookAdmin({ ...b.config, projectId: 'A', apiKey: b.mgmt.apiKey }).listWorkflows(),
    404,
  );
  await rejects(new WebhookAdmin({ ...f.config, apiKey: f.pub.apiKey }).registerEvent(eventConfig), 403);
  await rejects((await f.clients('A', 'Shop')).client.publish('paid.v1', { n: 2 }), 403);
  const read = await issue(f.db, 'A', 'operator', 'Pay', ['events:read']);
  await rejects(new Webhook({ ...f.config, apiKey: read.apiKey }).getDeliveries(eventId), 403);
  for (const path of [
    'events/bad.id',
    'events/a%2Fb',
    'deliveries?eventId=bad.id',
    'deliveries?eventId=a&eventId=b',
    'events/' + eventId + '?unknown=1',
    'deliveries?eventId=' + eventId + '&cursor=fake',
  ])
    assert.equal((await f.raw(path)).status, 400);
  assert.equal((await f.raw('events', '{')).status, 400);
  assert.equal((await f.raw('events', { event: 'paid.v1', data: { n: 3 } })).status, 400);
  assert.equal((await f.raw('events/batch', { events: [], pad: 'x'.repeat(262144) })).status, 413);
  assert.equal((await f.raw('events', { pad: 'x'.repeat(262144) })).status, 413);
  assert.equal((await f.raw('events/' + eventId, undefined, 'secret-value')).status, 401);
  const next = await rotate(f.db, 'A', f.pub.keyId);
  await rejects(f.client.getEventStatus(eventId), 401);
  assert.equal((await f.raw('events/' + eventId, undefined, next.apiKey)).status, 200);
  await revoke(f.db, 'A', next.keyId);
  assert.deepEqual(await f.raw('events/' + eventId, undefined, next.apiKey), {
    status: 401,
    error: { code: 'UNAUTHORIZED', message: 'Invalid credentials' },
  });
  assert.equal((await f.db.one('SELECT count(*) n FROM credentials WHERE digest=?', next.apiKey)).n, 0);
});
