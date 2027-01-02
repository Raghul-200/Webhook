import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { createBridge } from '../src/dashboard.js';
import { Webhook, WebhookAdmin } from '../../reference/hookbridge.mjs';
import { eventConfig, workflowConfig } from './fixture.js';

test('CLI provisioning, separate server and worker processes with automatic migration', async (t) => {
  const searchPath = 'hb_cli_' + randomUUID().replaceAll('-', '');
  const dbAdmin = new Pool({ connectionString: process.env.DATABASE_URL });
  await dbAdmin.query(`CREATE SCHEMA "${searchPath}"`);
  const options = {
    windowsHide: true,
    env: {
      ...process.env,
      PORT: '0',
      PGOPTIONS: `-c search_path=${searchPath}`,
      HB_MASTER_KEY: randomBytes(32).toString('hex'),
      HB_EGRESS_HOSTS: 'hooks.example',
    },
  };
  const children = [];
  function launch(script) {
    const child = spawn(process.execPath, ['src/' + script + '.js'], options);
    children.push(child);
    return child;
  }
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const closed = once(child, 'close');
      child.kill();
      await closed;
    }
    await dbAdmin.query(`DROP SCHEMA "${searchPath}" CASCADE`);
    await dbAdmin.end();
  });
  const cli = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, ['src/admin.js', ...args], {
        ...options,
        stdio: 'pipe',
        encoding: 'utf8',
      }),
    );
  cli('provision', 'A', 'op', 'Pay', 'Shop');
  const producer = cli('issue', 'A', 'op', 'Pay');
  const manager = cli('issue', 'A', 'op', '-');
  const server = launch('server');
  const [message] = await once(server.stdout, 'data', { signal: AbortSignal.timeout(8000) });
  const baseURL = 'http://127.0.0.1:' + message.toString().trim().split(' ').at(-1);
  const config = { baseURL, allowLocalHttp: true, projectId: 'A', maxRetries: 0 };
  const client = new Webhook({ ...config, apiKey: producer.apiKey });
  const admin = new WebhookAdmin({ ...config, apiKey: manager.apiKey });
  await admin.registerEvent(eventConfig);
  await admin.registerEvent({ ...eventConfig, name: 'done.v1', producerServiceId: 'Shop' });
  const { workflowId } = await admin.createWorkflow(workflowConfig);
  await admin.publishWorkflow(workflowId);
  await client.publish('paid.v1', { n: 1 }, { correlationId: 'test' });
  assert.equal((await admin.listInstances()).items[0].status, 'running');
  launch('runner');
  for (let n = 0; n < 60; n++) {
    if ((await admin.listInstances()).items[0].status === 'overdue') break;
    await sleep(100);
  }
  assert.equal((await admin.listInstances()).items[0].status, 'overdue');
  assert.equal(cli('inspect', 'A').credentials.length, 2);
  cli('revoke', 'A', producer.keyId);
  await assert.rejects(client.publish('paid.v1', { n: 1 }), (err) => err.status === 401);
});

test('separate worker resumes and pauses after dashboard decisions without a restart', async (t) => {
  const searchPath = 'hb_approvals_' + randomUUID().replaceAll('-', '');
  const dbAdmin = new Pool({ connectionString: process.env.DATABASE_URL });
  await dbAdmin.query(`CREATE SCHEMA "${searchPath}"`);
  const saved = { ...process.env };
  process.env.PGOPTIONS = `-c search_path=${searchPath}`;
  process.env.HB_MASTER_KEY = randomBytes(32).toString('hex');
  process.env.HB_EGRESS_HOSTS = '';
  const bridge = await createBridge();
  const child = spawn(process.execPath, ['src/runner.js'], {
    windowsHide: true,
    stdio: 'ignore',
    env: process.env,
  });
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) {
      const closed = once(child, 'close');
      child.kill();
      await closed;
    }
    await bridge.close();
    for (const key of ['PGOPTIONS', 'HB_MASTER_KEY', 'HB_EGRESS_HOSTS']) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    await dbAdmin.query(`DROP SCHEMA "${searchPath}" CASCADE`);
    await dbAdmin.end();
  });
  async function waitFor(state) {
    for (let i = 0; i < 80; i++) {
      if ((await bridge.overview()).worker === state) return;
      await sleep(100);
    }
    assert.equal((await bridge.overview()).worker, state);
  }
  const project = {
    id: 'test',
    owner: 'dev',
    endpoints: ['https://hooks.example/receive'],
    version: 0,
  };
  await bridge.manage(project, { action: 'connect' });
  await bridge.manage(project, { action: 'requestApproval', serviceId: 'service-1' });
  const { requestId } = (await bridge.overview()).approvals[0];
  await waitFor('paused');
  await bridge.decide('operator', { requestId, action: 'approve' });
  await waitFor('running');
  await bridge.decide('operator', { requestId, action: 'revoke' });
  await waitFor('paused');
});
