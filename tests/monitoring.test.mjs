import test from 'node:test';
import assert from 'node:assert/strict';
import { mockServer, reply } from './helpers/mock-server.mjs';

test('monitoring returns live server data with cursor encoding', async t => {
  const cursor = 'x +&/=雪';
  const fixtures = [
    { eventId: 'E1', status: 'accepted', routingStatus: 'routed', deliverySummary: { sent: 2 } },
    { items: [{ deliveryId: 'D1', eventId: 'E1', status: 'pending', attemptCount: 1 }], nextCursor: cursor },
    { items: [{ attemptId: 'A1', deliveryId: 'D1', httpStatus: 503 }], nextCursor: null },
    { status: 'live' },
  ];
  const { client, requests } = await mockServer(t, (res, _, n) => reply(res, 200, fixtures[n - 1]));
  assert.deepEqual(await client.getEventStatus('E1'), fixtures[0]);
  assert.deepEqual(await client.getDeliveries('E1', cursor), fixtures[1]);
  assert.deepEqual(await client.getDeliveryAttempts('D1', cursor), fixtures[2]);
  assert.deepEqual(await client.healthCheck(), fixtures[3]);
  assert.deepEqual(requests.map(r => r.url), ['/v1/events/E1',
    '/v1/deliveries?eventId=E1&cursor=x+%2B%26%2F%3D%E9%9B%AA',
    '/v1/deliveries/D1/attempts?cursor=x+%2B%26%2F%3D%E9%9B%AA', '/v1/health/live']);
  for (const r of requests) {
    assert.equal(r.method, 'GET');
    assert.equal(r.headers.authorization, 'Bearer producer');
    assert.equal(r.body, '');
  }
});

test('unsafe identifiers or invalid cursors fail locally', async t => {
  const { client, requests } = await mockServer(t, res => reply(res, 200));
  for (const id of ['.', '..', 'a/b', 'a?bad', '%2F', '', null, 1]) {
    await assert.rejects(client.getEventStatus(id), TypeError);
    await assert.rejects(client.getDeliveries(id), TypeError);
    await assert.rejects(client.getDeliveryAttempts(id), TypeError);
  }
  await assert.rejects(client.getDeliveries('E', ''), TypeError);
  await assert.rejects(client.getDeliveryAttempts('D', 123), TypeError);
  assert.equal(requests.length, 0);
});

test('monitoring rejects unauthenticated, mismatched and malformed responses', async t => {
  const { client } = await mockServer(t, (res, _, n) => reply(res, n === 1 ? 401 : 200,
    [{}, { eventId: 'other', status: 'ok' }, { items: [null] }, { items: [], nextCursor: 42 }, {}][n - 1]));
  await assert.rejects(client.getEventStatus('E'), { code: 'AUTHENTICATION_ERROR' });
  for (const call of [() => client.getEventStatus('E'), () => client.getDeliveries('E'),
    () => client.getDeliveryAttempts('D'), () => client.healthCheck()]) {
    await assert.rejects(call(), { code: 'INVALID_RESPONSE', attempts: 1, outcomeUnknown: false });
  }
});
