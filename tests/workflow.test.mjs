import test from 'node:test';
import assert from 'node:assert/strict';
import { mockServer, reply } from './helpers/mock-server.mjs';

const paid = { key: 'paid', event: 'payment.succeeded.v1', producer: 'Payment', deadlineMs: 0 };
const shipped = { key: 'sent', event: 'order.sent.v1', producer: 'Orders', deadlineMs: 30000 };
const draft = { name: 'checkout', trigger: paid.event, steps: [paid, shipped], dependencies: [['paid', 'sent']] };

test('workflow lifecycle and instance filters preserve backend data', async t => {
  const workflow = { workflowId: 'W1', version: 3 };
  const instance = { instanceId: 'I1', status: 'late', missingSteps: ['sent'], correlationId: 'checkout:42' };
  const results = [{ workflowId: 'W1' }, workflow, { items: [workflow], nextCursor: null },
    { items: [instance] }, instance];
  const { admin, requests } = await mockServer(t, (res, _, n) => reply(res, n === 1 ? 201 : 200, results[n - 1]));
  assert.deepEqual(await admin.createWorkflow(draft), results[0]);
  assert.deepEqual(await admin.publishWorkflow('W1'), workflow);
  assert.deepEqual(await admin.listWorkflows('+/'), results[2]);
  assert.deepEqual(await admin.listInstances({ correlationId: 'checkout:42', status: 'late', cursor: '&=' }), results[3]);
  assert.deepEqual(await admin.getInstance('I1'), instance);
  assert.deepEqual(requests[0].json, draft);
  assert.deepEqual(requests.map(r => r.method), ['POST', 'POST', 'GET', 'GET', 'GET']);
  assert.deepEqual(requests.map(r => r.url), ['workflows', 'workflows/W1/publish', 'workflows?cursor=%2B%2F',
    'workflow-instances?correlationId=checkout%3A42&status=late&cursor=%26%3D',
    'workflow-instances/I1'].map(path => '/v1/projects/P1/' + path));
});

test('rejects missing fields, duplicate keys, invalid events and graph errors locally', async t => {
  const { admin, requests } = await mockServer(t, res => reply(res, 400));
  for (const invalid of [null, {}, { ...draft, trigger: 'bad name' }, { ...draft, name: '' },
    { ...draft, steps: [] }, { ...draft, steps: [paid, paid] }, { ...draft, dependencies: null }]) {
    await assert.rejects(admin.createWorkflow(invalid), TypeError);
  }
  for (const change of [{ deadlineMs: -1 }, { deadlineMs: 1.5 }, { key: '/' }, { producer: '' }, { event: '' }]) {
    await assert.rejects(admin.createWorkflow({ ...draft, steps: [paid, { ...shipped, ...change }] }), TypeError);
  }
  for (const dependencies of [[['paid', 'paid']], [['paid', 'other']], [['paid']],
    [['paid', 'sent'], ['sent', 'paid']]]) {
    await assert.rejects(admin.createWorkflow({ ...draft, dependencies }), TypeError);
  }
  for (const filters of [{ unknown: 'x' }, { status: [] }, { correlationId: '' }, { cursor: 1 }]) {
    await assert.rejects(admin.listInstances(filters), TypeError);
  }
  await assert.rejects(admin.publishWorkflow('..'), TypeError);
  await assert.rejects(admin.getInstance('bad/id'), TypeError);
  assert.equal(requests.length, 0);
});

test('workflow writes are unsafe to retry, invalid instance status is never inferred', async t => {
  const { admin, requests } = await mockServer(t, (res, _, n) => reply(res, n <= 2 ? 503 : 200, { instanceId: 'I1' }));
  await assert.rejects(admin.createWorkflow(draft), { attempts: 1, retryable: false });
  await assert.rejects(admin.publishWorkflow('W1'), { attempts: 1, retryable: false });
  await assert.rejects(admin.getInstance('I1'), { code: 'INVALID_RESPONSE' });
  assert.equal(requests.length, 3);
});
