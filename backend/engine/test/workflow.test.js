import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, eventConfig, workflowConfig, rejects } from './fixture.js';
import { worker } from '../src/worker.js';

test('frozen DAGs, pre-trigger observation, causal metadata, deadlines and tenant isolation', async (t) => {
  const f = await fixture(t);
  const { db, admin, client } = f;
  const other = await f.clients('B');
  const shop = (await f.clients('A', 'Shop')).client;
  for (const name of ['paid.v1', 'done.v1', 'extra.v1'])
    await admin.registerEvent({
      ...eventConfig,
      name,
      producerServiceId: name === 'paid.v1' ? 'Pay' : 'Shop',
    });
  const extra = { event: 'extra.v1', producer: 'Shop', deadlineMs: 0, key: 'extra' };
  await rejects(
    admin.createWorkflow({
      ...workflowConfig,
      steps: [...workflowConfig.steps, extra],
      dependencies: [
        ['done', 'extra'],
        ['extra', 'done'],
      ],
    }),
    400,
  );
  await rejects(admin.createWorkflow({ ...workflowConfig, dependencies: [['paid', 'missing']] }), 400);
  await rejects(
    admin.createWorkflow({
      ...workflowConfig,
      steps: [...workflowConfig.steps, { ...extra, key: 'paid' }],
    }),
    400,
  );
  await rejects(
    admin.createWorkflow({
      ...workflowConfig,
      steps: [...workflowConfig.steps, { ...extra, deadlineMs: -1 }],
    }),
    400,
  );
  await rejects(
    admin.createWorkflow({
      ...workflowConfig,
      steps: [...workflowConfig.steps, { ...extra, producer: 'Pay' }],
    }),
    404,
  );
  const { workflowId } = await admin.createWorkflow(workflowConfig);
  await rejects(other.admin.publishWorkflow(workflowId), 404);
  const version = await admin.publishWorkflow(workflowId);
  assert.deepEqual(await admin.publishWorkflow(workflowId), version);
  await assert.rejects(db.run("UPDATE workflows SET name='new' WHERE workflowId=?", workflowId));
  await client.publish('paid.v1', { n: 1 });
  await shop.publish('done.v1', { n: 1 }, { correlationId: 'early', causationId: 'upstream' });
  assert.equal((await admin.listInstances()).items.length, 0);
  await client.publish('paid.v1', { n: 1 }, { correlationId: 'early' });
  const [early] = (await admin.listInstances()).items;
  assert.equal(early.status, 'completed');
  assert.equal(early.steps[1].causationId, 'upstream');
  await rejects(other.admin.getInstance(early.instanceId), 404);
  const { eventId } = await client.publish('paid.v1', { n: 2 }, { correlationId: 'late' });
  f.clock += 1001;
  await worker(db, f.keys, { now: f.now }).recover();
  const [overdue] = (await admin.listInstances({ status: 'overdue' })).items;
  assert.equal(overdue.steps[1].status, 'overdue');
  assert.equal(overdue.steps[1].deadlineAt, new Date(f.clock - 1).toISOString());
  const opts = { correlationId: 'late', causationId: eventId, idempotencyKey: 'done' };
  await shop.publish('done.v1', { n: 2 }, opts);
  await shop.publish('done.v1', { n: 2 }, opts);
  const late = await admin.getInstance(overdue.instanceId);
  assert.equal(late.status, 'completed_late');
  assert.equal(late.steps[1].causationId, eventId);
  assert.equal((await db.one('SELECT count(*) n FROM observations')).n, 4);
  const page1 = await admin.listInstances();
  assert.equal(
    (await admin.listInstances({ cursor: page1.nextCursor })).items[0].instanceId,
    late.instanceId,
  );
  await rejects(other.admin.listInstances({ cursor: page1.nextCursor }), 400);
});
