import test from 'node:test';
import assert from 'node:assert/strict';
import { WebhookAdmin } from '../hookbridge.mjs';
import { mockServer, reply, receipt } from './helpers/mock-server.mjs';

const event = { name: 'paid.v1', producerServiceId: 'S', schema: { type: 'object',
  required: ['id'], properties: { id: { type: 'string' } } } };
const dest = { serviceId: 'S2', url: 'https://orders.example.org/hooks/pay' };
const sub = { eventTypeId: 'T', destinationId: 'D', filter: {}, retryPolicy: { maxAttempts: 3 } };

test('project routes, separate credential and pending verification', async t => {
  const fixtures = [[201, { eventTypeId: 'T' }], [201, { destinationId: 'D' }],
    [202, { destinationId: 'D', status: 'pending' }], [201, { subscriptionId: 'A' }]];
  const { admin, requests } = await mockServer(t, (res, _, n) => reply(res, ...fixtures[n - 1]));
  assert.deepEqual(await admin.registerEvent(event), fixtures[0][1]);
  assert.deepEqual(await admin.registerDestination(dest), fixtures[1][1]);
  assert.deepEqual(await admin.verifyDestination('D'), fixtures[2][1]);
  assert.deepEqual(await admin.createSubscription(sub), fixtures[3][1]);
  assert.deepEqual(requests.map(r => r.json), [event, { ...dest, timeoutMs: 5000 }, undefined, sub]);
  assert.deepEqual(requests.map(r => r.url), ['event-types', 'destinations', 'destinations/D/verify',
    'subscriptions'].map(path => '/v1/projects/P1/' + path));
  for (const req of requests) {
    assert.equal(req.method, 'POST');
    assert.equal(req.headers.authorization, 'Bearer management');
    assert.equal(req.headers['idempotency-key'], undefined);
  }
});

test('invalid management inputs never reach the API', async t => {
  const { config, admin, requests } = await mockServer(t, res => reply(res, 500));
  for (const projectId of [undefined, '', '..', 'a/b']) {
    assert.throws(() => new WebhookAdmin({ ...config, projectId }), TypeError);
  }
  for (const invalid of [null, {}, { ...event, name: '/' }, { ...event, producerServiceId: '' },
    { ...event, schema: [] }, { ...event, schema: { type: 'object', required: [1] } },
    { ...event, schema: { type: 'object', properties: { name: null } } }]) {
    await assert.rejects(admin.registerEvent(invalid), TypeError);
  }
  for (const url of ['http://localhost', 'https://a:b@host', 'https://x#', 'bad', 'https:///host']) {
    await assert.rejects(admin.registerDestination({ ...dest, url }), TypeError);
  }
  await assert.rejects(admin.registerDestination({ ...dest, timeoutMs: 0 }), TypeError);
  await assert.rejects(admin.verifyDestination('../'), TypeError);
  await assert.rejects(admin.createSubscription({}), TypeError);
  await assert.rejects(admin.createSubscription({ ...sub, filter: [] }), TypeError);
  await assert.rejects(admin.createSubscription({ ...sub, retryPolicy: null }), TypeError);
  await assert.rejects(admin.replayDelivery('D', '  '), TypeError);
  await assert.rejects(admin.replayDelivery('..', 'again'), TypeError);
  await assert.rejects(admin.replayDelivery('D', 'again', ''), TypeError);
  assert.equal(requests.length, 0);
});

test('unsafe writes never automatically retransmit', async t => {
  const { admin, requests } = await mockServer(t, res => reply(res, 503));
  for (const call of [() => admin.registerEvent(event), () => admin.registerDestination(dest),
    () => admin.createSubscription(sub), () => admin.verifyDestination('D')]) {
    await assert.rejects(call(), { attempts: 1, status: 503, retryable: false, outcomeUnknown: true });
  }
  assert.equal(requests.length, 4);
});

test('keyed replay returns new delivery and retries only the same request', async t => {
  t.mock.method(Math, 'random', () => 0);
  const ack = { ...receipt, deliveryId: 'D2' };
  const { admin, requests } = await mockServer(t, (res, _, n) => n === 1 ? res.destroy() : reply(res, 202, ack));
  assert.deepEqual(await admin.replayDelivery('D1', 'restored', 'my-key'), ack);
  await admin.replayDelivery('D1', 'again');
  assert.equal(requests.length, 3);
  for (const r of requests.slice(0, 2)) {
    assert.equal(r.method, 'POST');
    assert.equal(r.url, '/v1/deliveries/D1/replay');
    assert.equal(r.headers['idempotency-key'], 'my-key');
    assert.deepEqual(r.json, { reason: 'restored' });
  }
  assert.match(requests[2].headers['idempotency-key'], /^[a-f0-9-]{36}$/);
});

test('rejects invalid replay and verification acknowledgements', async t => {
  const { admin } = await mockServer(t, (res, _, n) => reply(res, n === 1 ? 200 : 202, { ...receipt, deliveryId: 'D' }));
  await assert.rejects(admin.replayDelivery('X', 'retry'), { code: 'ACKNOWLEDGEMENT_ERROR' });
  await assert.rejects(admin.replayDelivery('D', 'retry'), { outcomeUnknown: true });
  await assert.rejects(admin.verifyDestination('D'), { code: 'ACKNOWLEDGEMENT_ERROR' });
});
