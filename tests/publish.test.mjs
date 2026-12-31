import test from 'node:test';
import assert from 'node:assert/strict';
import { generateIdempotencyKey } from '../hookbridge.mjs';
import { mockServer, reply, receipt } from './helpers/mock-server.mjs';

const event = 'payment.succeeded.v1';
const data = { amount: 100, values: [true, null, { name: '₹' }] };
const item = { event, data, idempotencyKey: 'k1' };
const second = { ...item, idempotencyKey: 'k2' };
const firstOK = { ...receipt, idempotencyKey: 'k1' };

test('202 receipt, metadata, generated and explicit keys, JSON headers', async t => {
  const { client, requests } = await mockServer(t, res => reply(res, 202, receipt));
  const metadata = { correlationId: 'checkout-1', causationId: null };
  assert.deepEqual(await client.publish(event, data, { ...metadata, idempotencyKey: 'one' }), receipt);
  await client.publish(event, data, { causationId: 'E0' });
  await client.publish(event, data);
  const [a, b, c] = requests;
  assert.equal(requests.length, 3);
  assert.equal(a.method, 'POST');
  assert.equal(a.url, '/v1/events');
  assert.equal(a.headers.authorization, 'Bearer producer');
  assert.equal(a.headers.accept, 'application/json');
  assert.equal(a.headers['content-type'], 'application/json');
  assert.equal(a.headers['idempotency-key'], 'one');
  assert.deepEqual(a.json, { event, data, ...metadata });
  assert.equal(b.json.causationId, 'E0');
  const keys = [b.headers['idempotency-key'], c.headers['idempotency-key'], generateIdempotencyKey()];
  for (const key of keys) assert.match(key, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(new Set(keys).size, 3);
});

test('invalid event names, metadata, signal and JSON rejected before sending', async t => {
  const { client, requests } = await mockServer(t, res => reply(res, 202, receipt));
  const circular = {};
  circular.x = circular;
  for (const name of [undefined, '', [], '-bad', 'foo bar', 'x'.repeat(129), 'a/b']) {
    await assert.rejects(client.publish(name, {}), TypeError);
  }
  for (const invalid of [null, 1, undefined, [], 'a', circular, { n: NaN }, { n: Infinity },
    { n: -Infinity }, { n: 1n }, { k: undefined }, { f: () => 1 }, { d: new Date() },
    { d: new Map() }, { k: Symbol() }, { [Symbol()]: 1 }, { x: Array(2) },
    { get x() { throw Error('do not call'); } }, { x: '₹'.repeat(90000) }]) {
    await assert.rejects(client.publish(event, invalid), TypeError);
  }
  for (const invalid of [null, [], { idempotencyKey: '' }, { idempotencyKey: 'key\r\n' },
    { idempotencyKey: null }, { correlationId: 3 }, { causationId: '../' }, { signal: {} }]) {
    await assert.rejects(client.publish(event, data, invalid), TypeError);
  }
  assert.equal(requests.length, 0);
});

test('exact byte boundary includes event wrapper', async t => {
  const { client } = await mockServer(t, res => reply(res, 202, receipt));
  const x = 'a'.repeat(262144 - Buffer.byteLength(JSON.stringify({ event, data: { x: '' } })));
  await client.publish(event, { x });
  await assert.rejects(client.publish(event, { x: x + 'a' }), TypeError);
});

test('mismatched status or malformed receipt is uncertain and never retried', async t => {
  const fixtures = [[200, receipt], [204], [202, {}], [202, { ...receipt, status: 'ok' }],
    [202, { ...receipt, eventId: '..' }], [202, null], [202, []]];
  const { client, requests } = await mockServer(t, (res, _, n) => {
    if (n <= fixtures.length) reply(res, ...fixtures[n - 1]);
    else res.writeHead(202).end('{');
  });
  for (let i = 0; i <= fixtures.length; i++) {
    await assert.rejects(client.publish(event, data), { code: 'ACKNOWLEDGEMENT_ERROR',
      attempts: 1, retryable: false, outcomeUnknown: true });
  }
  assert.equal(requests.length, fixtures.length + 1);
});

test('batch validates every item, unique keys, length and combined size', async t => {
  const { client, requests } = await mockServer(t, res => reply(res, 200, {}));
  const large = { content: 'a'.repeat(135000) };
  for (const items of [null, [], Array(101).fill(item), [{ event, data }], [item, item],
    [item, { ...second, event: '/' }], [item, { ...second, data: null }], [item, null],
    [{ ...item, data: large }, { ...second, data: large }]]) {
    await assert.rejects(client.publishBatch(items), TypeError);
  }
  assert.equal(requests.length, 0);
});

test('single and 100-item batch, no request-wide key', async t => {
  const { client, requests } = await mockServer(t, (res, req) => reply(res, 200, {
    results: req.json.events.map(({ idempotencyKey }, i) => ({ ...receipt, eventId: 'E' + i, idempotencyKey })),
  }));
  for (const length of [1, 100]) {
    const events = Array.from({ length }, (_, i) => ({ ...item, idempotencyKey: 'k' + i }));
    assert.equal((await client.publishBatch(events)).results.length, length);
    assert.deepEqual(requests.at(-1).json, { events });
    assert.equal(requests.at(-1).headers['idempotency-key'], undefined);
    assert.equal(requests.at(-1).url, '/v1/events/batch');
  }
});

test('lost batch response retries original bytes, exposes unordered partial rejection', async t => {
  t.mock.method(Math, 'random', () => 0);
  const partial = { results: [{ idempotencyKey: 'k2', status: 'rejected', code: 'INVALID', retryable: false }, firstOK] };
  const { client, requests } = await mockServer(t, (res, _, n) => n === 1 ? res.destroy() : reply(res, 200, partial));
  assert.deepEqual(await client.publishBatch([item, second]), partial);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].body, requests[1].body);
});

test('malformed, missing, duplicate and foreign result keys are uncertain', async t => {
  const bad = [[], [firstOK], [firstOK, firstOK], [firstOK, { ...firstOK, idempotencyKey: 'k3' }],
    [firstOK, { idempotencyKey: 'k2', status: 'rejected' }], [firstOK, null]];
  const { client } = await mockServer(t, (res, _, n) => reply(res, 200, { results: bad[n - 1] }));
  for (const _ of bad) await assert.rejects(client.publishBatch([item, second]),
    { code: 'ACKNOWLEDGEMENT_ERROR', attempts: 1, outcomeUnknown: true });
});
