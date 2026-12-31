import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { inspect } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import * as sdk from '../hookbridge.mjs';
import { mockServer, reply, receipt } from './helpers/mock-server.mjs';

const { Webhook, WebhookAdmin, WebhookError } = sdk;
const base = { baseURL: 'https://api.example.org', apiKey: 'redact-this' };

test('only the seven exports and requested methods are public', () => {
  assert.deepEqual(Object.keys(sdk), ['Webhook', 'WebhookAdmin', 'WebhookError', 'createWebhookHandler',
    'generateIdempotencyKey', 'verifySignature', 'verifyWebhook']);
  const methods = type => Object.getOwnPropertyNames(type.prototype).slice(1);
  assert.deepEqual(methods(Webhook), ['publish', 'publishBatch', 'getEventStatus', 'getDeliveries',
    'getDeliveryAttempts', 'healthCheck']);
  assert.deepEqual(methods(WebhookAdmin), ['registerEvent', 'registerDestination', 'verifyDestination',
    'createSubscription', 'replayDelivery', 'createWorkflow', 'publishWorkflow', 'listWorkflows',
    'listInstances', 'getInstance']);
  assert.deepEqual(methods(WebhookError), []);
});

test('constructors are offline, private and validate configuration', t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail());
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    const config = { ...base, baseURL: `http://${host}:3000/` };
    assert.throws(() => new Webhook(config), TypeError);
    new Webhook({ ...config, allowLocalHttp: true, maxRetries: 0, timeoutMs: 1 });
  }
  assert.doesNotMatch(inspect(new Webhook({ ...base, timeoutMs: 60000, maxRetries: 5 })), /redact-this/);
  for (const config of [null, undefined, {}, { baseURL: base.baseURL }, { ...base, apiKey: '  ' },
    { ...base, apiKey: 'abc\r\ndef' }, { ...base, allowLocalHttp: 1 }, { ...base, timeoutMs: 0 },
    { ...base, timeoutMs: 60001 }, { ...base, timeoutMs: 1.5 }, { ...base, maxRetries: 6 },
    { ...base, maxRetries: -1 }, { ...base, maxRetries: NaN }]) {
    assert.throws(() => new Webhook(config), TypeError);
  }
  for (const baseURL of ['bad', 'http://example.org', 'http://localhost.example.org',
    'https://redact-this@x', 'https://x/?', 'https://x#', 'https://x/path', 'https://x/a/..',
    'ftp://localhost', 'http://[::2]']) {
    assert.throws(() => new Webhook({ ...base, baseURL, allowLocalHttp: true }),
      e => e instanceof TypeError && !inspect(e).includes('redact-this'));
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('concurrent clients and request retries are isolated', async t => {
  t.mock.method(Math, 'random', () => 0);
  const { config, client, requests } = await mockServer(t, (res, req, n) => {
    if (n === 1) return reply(res, 503);
    reply(res, 202, { ...receipt, eventId: req.json.event });
  });
  const other = new Webhook({ ...config, apiKey: 'another' });
  const result = await Promise.all([client.publish('one', {}), other.publish('two', {}), client.publish('three', {})]);
  assert.deepEqual(result.map(r => r.eventId), ['one', 'two', 'three']);
  assert.equal(requests.length, 4);
  assert.equal(new Set(requests.map(r => r.headers['idempotency-key'])).size, 3);
  for (const r of requests) {
    assert.equal(r.headers.authorization, r.json.event === 'two' ? 'Bearer another' : 'Bearer producer');
  }
});

for (const status of [408, 429, 500, 502, 503, 504]) {
  test(`retries ${status} once, stops on acknowledgement and reuses snapshot`, async t => {
    t.mock.method(Math, 'random', () => 0);
    const data = { a: 1 };
    const { client, requests } = await mockServer(t, (res, _, n) => {
      data.a++;
      if (n === 1) reply(res, status, {}, { 'Retry-After': 'invalid' });
      else reply(res, 202, receipt);
    });
    assert.deepEqual(await client.publish('test', data), receipt);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].body, requests[1].body);
    assert.equal(requests[0].json.data.a, 1);
    assert.equal(requests[0].headers['idempotency-key'], requests[1].headers['idempotency-key']);
  });
}

for (const status of [400, 401, 403, 404, 409, 413, 422]) {
  test(`permanent ${status} stops and redacts server body`, async t => {
    const { client, requests } = await mockServer(t, res => reply(res, status, { detail: 'producer secret' }));
    await assert.rejects(client.publish('x', { secret: 'sensitive' }), e => {
      assert.ok(e instanceof WebhookError);
      assert.equal(e.status, status);
      assert.equal(e.retryable, false);
      assert.equal(e.outcomeUnknown, false);
      assert.equal(e.attempts, 1);
      assert.doesNotMatch(inspect(e), /producer|secret|sensitive/);
      assert.equal(e.code, ({ 401: 'AUTHENTICATION_ERROR', 403: 'AUTHORIZATION_ERROR',
        409: 'IDEMPOTENCY_CONFLICT' })[status] ?? 'HTTP_ERROR');
      return true;
    });
    assert.equal(requests.length, 1);
  });
}

test('default retry exhaustion keeps failure category and retryability', async t => {
  t.mock.method(Math, 'random', () => 0);
  const { client, requests } = await mockServer(t, res => reply(res, 503));
  await assert.rejects(client.publish('x', {}), { code: 'HTTP_ERROR', status: 503, attempts: 4,
    retryable: true, outcomeUnknown: true });
  assert.equal(requests.length, 4);
});

for (const format of ['seconds', 'date']) {
  test(`honors Retry-After ${format}`, async t => {
    t.mock.method(Math, 'random', () => 0);
    const { client, requests } = await mockServer(t, (res, _, n) => {
      const delay = format === 'seconds' ? '1' : new Date(Date.now() + 2000).toUTCString();
      if (n === 1) reply(res, 429, {}, { 'Retry-After': delay });
      else reply(res, 204);
    });
    assert.equal(await client.healthCheck(), null);
    assert.ok(requests[1].time - requests[0].time >= 980);
  });
}

test('excessive Retry-After stops without consuming retry budget', async t => {
  const { client } = await mockServer(t, res => reply(res, 503, {}, { 'Retry-After': '61' }));
  await assert.rejects(client.healthCheck(), { status: 503, retryable: true, attempts: 1, outcomeUnknown: false });
});

test('lost ACK after persistence reuses original receipt', async t => {
  t.mock.method(Math, 'random', () => 0);
  const durable = new Map();
  const { client, requests } = await mockServer(t, (res, req, n) => {
    const k = req.headers['idempotency-key'];
    if (!durable.has(k)) durable.set(k, { ...receipt, eventId: 'E' + n });
    if (n === 1) res.destroy();
    else reply(res, 202, durable.get(k));
  });
  assert.deepEqual(await client.publish('x', {}), receipt);
  assert.equal(durable.size, 1);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].body, requests[1].body);
});

test('network disconnect exhaustion preserves uncertainty', async t => {
  t.mock.method(Math, 'random', () => 0);
  const { client } = await mockServer(t, res => res.destroy(), { maxRetries: 1 });
  await assert.rejects(client.publish('x', {}), { code: 'NETWORK_ERROR', status: 0, attempts: 2,
    retryable: true, outcomeUnknown: true });
});

test('timeout awaiting headers and timeout while reading the body', async t => {
  t.mock.method(Math, 'random', () => 0);
  const { client } = await mockServer(t, (res, _, n) => {
    if (n > 1) {
      res.writeHead(202);
      res.write('{');
    }
  }, { timeoutMs: 180, maxRetries: 1 });
  await assert.rejects(client.publish('x', {}), { code: 'REQUEST_TIMEOUT', attempts: 2,
    status: 202, outcomeUnknown: true });
});

test('respects explicit cancellation before fetch and during body consumption', async t => {
  const ac = new AbortController();
  const { client, requests } = await mockServer(t, res => {
    res.writeHead(202);
    res.write('{');
    setImmediate(() => ac.abort('private reason'));
  });
  const { signal } = ac;
  await assert.rejects(client.publish('a', {}, { signal }), { code: 'REQUEST_CANCELLED', attempts: 1,
    retryable: false, outcomeUnknown: true });
  await assert.rejects(client.publish('b', {}, { signal }), { code: 'REQUEST_CANCELLED', attempts: 0,
    outcomeUnknown: false });
  assert.equal(requests.length, 1);
  assert.equal(getEventListeners(signal, 'abort').length, 0);
});

test('cancellation interrupts retry sleep and removes listeners', { timeout: 2500 }, async t => {
  const ac = new AbortController();
  const { client, requests } = await mockServer(t, res => {
    reply(res, 429, {}, { 'Retry-After': '30' });
  });
  const pending = assert.rejects(client.publish('a', {}, { signal: ac.signal }), {
    code: 'REQUEST_CANCELLED', attempts: 1, outcomeUnknown: false,
  });
  while (!requests.length) await sleep(5);
  await sleep(50);
  ac.abort();
  await pending;
  assert.equal(requests.length, 1);
  assert.equal(getEventListeners(ac.signal, 'abort').length, 0);
});

test('redirect never forwards the request or credentials', async t => {
  const target = await mockServer(t, res => reply(res, 202, receipt));
  const { client } = await mockServer(t, res => reply(res, 307, {}, { Location: target.config.baseURL }));
  await assert.rejects(client.publish('x', {}), { status: 307, attempts: 1 });
  assert.equal(target.requests.length, 0);
});

test('bounds streamed responses and does not retry malformed success', async t => {
  const { client } = await mockServer(t, res => {
    res.writeHead(200);
    res.write(' '.repeat(1024 * 1024));
    res.end('{"status":"ok"}');
  });
  await assert.rejects(client.healthCheck(), { code: 'INVALID_RESPONSE', attempts: 1 });
});

test('an ACK timeout can recover using the identical request, without extra attempts', async t => {
  t.mock.method(Math, 'random', () => 0);
  const { client, requests } = await mockServer(t, (res, _, n) => {
    if (n === 2) reply(res, 202, receipt);
  }, { timeoutMs: 200, maxRetries: 1 });
  const { signal } = new AbortController();
  assert.deepEqual(await client.publish('event', { a: 2 }, { signal }), receipt);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].body, requests[1].body);
  assert.equal(requests[0].headers['idempotency-key'], requests[1].headers['idempotency-key']);
  assert.equal(getEventListeners(signal, 'abort').length, 0);
});

test('a later refusal cannot resolve the outcome of a previous lost ACK', async t => {
  t.mock.method(Math, 'random', () => 0);
  const { client } = await mockServer(t, (res, _, n) => n === 1 ? res.destroy() : reply(res, 401));
  await assert.rejects(client.publish('event', {}), {
    status: 401, attempts: 2, outcomeUnknown: true, retryable: false,
  });
});

test('permanent TLS failures are redacted and not retried', async t => {
  // Synthetic error to avoid shipping a certificate fixture or contacting a remote service.
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    const cause = Object.assign(new Error('private details'), { code: 'CERT_HAS_EXPIRED' });
    throw new TypeError('redact-this', { cause });
  });
  await assert.rejects(new Webhook(base).healthCheck(), e => {
    assert.equal(e.code, 'NETWORK_ERROR');
    assert.equal(e.retryable, false);
    assert.equal(e.cause.message, 'CERT_HAS_EXPIRED');
    assert.doesNotMatch(inspect(e), /redact-this|private details/);
    return true;
  });
  assert.equal(fetch.mock.callCount(), 1);
});

test('jittered exponential delay applies even with zero server delay', async t => {
  t.mock.method(Math, 'random', () => 0.2);
  const { client, requests } = await mockServer(t, (res, _, n) => {
    if (n < 3) reply(res, 429, {}, { 'Retry-After': '0' });
    else reply(res, 204);
  });
  await client.healthCheck();
  assert.ok(requests[1].time - requests[0].time >= 90);
  assert.ok(requests[2].time - requests[1].time >= 190);
});
