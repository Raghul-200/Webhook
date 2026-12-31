import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifySignature, verifyWebhook } from '../hookbridge.mjs';

const secret = 'a'.repeat(32);
const previous = '₹'.repeat(11);
const rawBody = Buffer.from('{ "eventId":"E1", "event":"order.v1","data":{"x":"₹"}, "causationId":null }\n');
const now = () => Math.floor(Date.now() / 1000);

function signed({ key = secret, timestamp = String(now()), deliveryId = 'D1', body = rawBody } = {}) {
  const bytes = Buffer.concat([Buffer.from([timestamp, deliveryId, ''].join('.')), body]);
  const signature = createHmac('sha256', key).update(bytes).digest('hex');
  return { rawBody: body, timestamp, deliveryId, signature, secrets: secret };
}

function input(s = signed()) {
  return { rawBody: s.rawBody, secrets: s.secrets, headers: {
    'X-HookBridge-Timestamp': s.timestamp,
    'x-hookbridge-delivery-id': s.deliveryId,
    'X-HOOKBRIDGE-SIGNATURE': s.signature,
  } };
}

test('exact UTF-8 bytes, header normalization and both rotation keys', () => {
  for (const key of [secret, previous]) {
    const s = { ...signed({ key }), secrets: [secret, previous] };
    assert.equal(verifySignature(s), true);
    assert.equal(verifySignature({ ...s, signature: s.signature.toUpperCase() }), true);
    const request = input(s);
    const expected = { payload: JSON.parse(rawBody), deliveryId: 'D1' };
    assert.deepEqual(verifyWebhook(request), expected);
    assert.deepEqual(verifyWebhook({ ...request, headers: new Headers(request.headers) }), expected);
  }
  assert.equal(verifySignature(signed({ key: previous })), false);
});

test('rejects tampering, reconstructed JSON and malformed fields without throwing', () => {
  const s = signed();
  assert.equal(verifySignature(null), false);
  for (const patch of [{ rawBody: Buffer.from(JSON.stringify(JSON.parse(rawBody))) },
    { rawBody: rawBody.toString() }, { rawBody: new Uint8Array(rawBody) },
    { timestamp: String(now() + 1) }, { timestamp: now() }, { deliveryId: 'D2' },
    { signature: undefined }, { signature: '0'.repeat(64) }, { signature: 'x'.repeat(64) },
    { signature: 'f'.repeat(63) }, { signature: 'f'.repeat(65) }, { secrets: null },
    { secrets: 'a'.repeat(31) }, { secrets: undefined }, { secrets: [] },
    { secrets: [secret, 'short'] }, { secrets: [secret, previous, previous] },
    { toleranceSeconds: 0 }, { toleranceSeconds: 901 }, { toleranceSeconds: 1.2 }]) {
    assert.equal(verifySignature({ ...s, ...patch }), false);
  }
  for (const timestamp of ['0' + now(), now() + '.0', '1e9', String(Date.now()), '']) {
    assert.equal(verifySignature(signed({ timestamp })), false);
  }
  assert.equal(verifySignature(signed({ deliveryId: '../D' })), false);
  assert.equal(verifySignature(signed({ body: Buffer.alloc(262144) })), true);
  assert.equal(verifySignature(signed({ body: Buffer.alloc(262145) })), false);
});

test('freshness is symmetric and inclusive, timestamp is authenticated', t => {
  t.mock.method(Date, 'now', () => 1800000000000);
  for (const delta of [-300, 300]) {
    const s = signed({ timestamp: String(now() + delta) });
    assert.equal(verifySignature(s), true);
    assert.equal(verifySignature({ ...s, toleranceSeconds: 299 }), false);
  }
  for (const delta of [-301, 301]) {
    const s = signed({ timestamp: String(now() + delta) });
    assert.equal(verifySignature(s), false);
    assert.equal(verifySignature({ ...s, timestamp: String(now()) }), false);
    assert.equal(verifySignature({ ...s, toleranceSeconds: 900 }), true);
    assert.throws(() => verifyWebhook(input(s)), { code: 'TIMESTAMP_EXPIRED', status: 401 });
  }
});

test('rejects absent, duplicate, array, comma-joined and inherited headers', () => {
  const request = input();
  const headers = request.headers;
  const malformed = [undefined, null, {}, Object.create(headers)];
  for (const [k, v] of Object.entries(headers)) {
    const duplicate = k === k.toLowerCase() ? k.toUpperCase() : k.toLowerCase();
    malformed.push({ ...headers, [k]: undefined }, { ...headers, [k]: [v] },
      { ...headers, [duplicate]: v }, { ...headers, [k]: v + ', ' + v });
  }
  for (const value of malformed) {
    assert.throws(() => verifyWebhook({ ...request, headers: value }), { code: 'SIGNATURE_INVALID', status: 401 });
  }
  assert.throws(() => verifyWebhook({ ...request, secrets: '' }), TypeError);
});

test('authenticates before decoding, rejects malformed signed envelopes', () => {
  const payload = JSON.parse(rawBody);
  const invalid = [Buffer.from('{'), Buffer.from([255]), Buffer.from('{"eventId":"E","event":"ok","data":{"n":1e400}}'),
    ...[null, [], {}, { ...payload, eventId: '..' }, { ...payload, event: 'bad event' },
      { ...payload, data: null }, { ...payload, data: [] }, { ...payload, correlationId: '' },
      { ...payload, causationId: 123 }].map(x => Buffer.from(JSON.stringify(x)))];
  for (const body of invalid) {
    assert.throws(() => verifyWebhook({ ...input(), rawBody: body }), { status: 401 });
    assert.throws(() => verifyWebhook(input(signed({ body }))), { status: 400, code: 'PAYLOAD_INVALID' });
  }
});
