import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createWebhookHandler } from '../hookbridge.mjs';

const secrets = 'b'.repeat(32);
const payload = { eventId: 'E1', event: 'order.confirmed.v1', data: { id: 42 }, correlationId: 'C' };

function request(delivery = 'D', text = JSON.stringify(payload)) {
  const body = Buffer.from(text);
  const stamp = String(Math.floor(Date.now() / 1000));
  return { body, headers: {
    'x-hookbridge-timestamp': stamp, 'x-hookbridge-delivery-id': delivery,
    'x-hookbridge-signature': createHmac('sha256', secrets).update(stamp + '.' + delivery + '.').update(body).digest('hex'),
  } };
}

async function handle(handler, req = request(), history = []) {
  const res = {
    status(code) { history.push(code); return this; },
    end(...args) { assert.deepEqual(args, []); history.push('end'); },
  };
  await handler(req, res);
  assert.deepEqual(history, [history[0], 'end']);
  return history[0];
}

test('requires valid configuration immediately and snapshots rotation keys', async () => {
  const processOnce = async () => {};
  for (const config of [undefined, {}, { secrets }, { processOnce }, { secrets, processOnce: 1 },
    { secrets: 'short', processOnce }, { secrets, processOnce, toleranceSeconds: 0 }]) {
    assert.throws(() => createWebhookHandler(config), TypeError);
  }
  const keys = [secrets];
  const handler = createWebhookHandler({ secrets: keys, processOnce });
  keys[0] = 'x'.repeat(32);
  assert.equal(await handle(handler), 204);
});

test('204 is emitted only after callback resolves', async () => {
  const commit = Promise.withResolvers();
  let event;
  const handler = createWebhookHandler({ secrets, async processOnce(value) {
    event = value;
    await commit.promise;
  } });
  const history = [];
  const pending = handle(handler, request(), history);
  await Promise.resolve();
  assert.deepEqual(event, { payload, deliveryId: 'D' });
  assert.deepEqual(history, []);
  commit.resolve();
  assert.equal(await pending, 204);
});

test('authentication failures and malformed signed JSON never call processOnce', async () => {
  let calls = 0;
  const handler = createWebhookHandler({ secrets, processOnce: async () => { calls++; } });
  const bad = request();
  bad.headers['x-hookbridge-signature'] = 'f'.repeat(64);
  assert.equal(await handle(handler, bad), 401);
  assert.equal(await handle(handler, { ...request(), body: payload }), 401);
  assert.equal(await handle(handler, request('D', 'x')), 400);
  assert.equal(await handle(handler, request('D', '{}')), 400);
  assert.equal(await handle(handler, { get headers() { throw Error('internal'); } }), 503);
  assert.equal(calls, 0);
});

test('callback exceptions are redacted and return 503', async () => {
  for (const processOnce of [() => { throw Error('private'); }, async () => { throw Error('private'); }]) {
    assert.equal(await handle(createWebhookHandler({ secrets, processOnce })), 503);
  }
});

test('mock transaction coalesces concurrent retries and later replay by event ID', async () => {
  // Test-only stand-in for a durable unique constraint and transaction.
  const transactions = new Map();
  const commit = Promise.withResolvers();
  let changes = 0;
  const handler = createWebhookHandler({ secrets, processOnce({ payload: event }) {
    if (!transactions.has(event.eventId)) {
      transactions.set(event.eventId, commit.promise.then(() => { changes++; }));
    }
    return transactions.get(event.eventId);
  } });
  const a = [], b = [];
  const pending = Promise.all([handle(handler, request(), a), handle(handler, request(), b)]);
  await Promise.resolve();
  assert.deepEqual([a, b], [[], []]);
  commit.resolve();
  assert.deepEqual(await pending, [204, 204]);
  assert.equal(await handle(handler, request('new-delivery')), 204);
  assert.equal(changes, 1);
});
