import express from 'express';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, randomUUID, createHmac } from 'node:crypto';
import { Pool } from 'pg';
import { config } from 'dotenv';
import { Webhook, WebhookAdmin } from '../../reference/hookbridge.mjs';
import { open } from '../src/db.js';
import { createApp } from '../src/app.js';
import { provision, issue, vault, activate, stage } from '../src/security.js';
import { worker } from '../src/worker.js';
import assert from 'node:assert/strict';

config({ path: new URL('../../.env', import.meta.url), quiet: true });

export const schema = { type: 'object', required: ['n'], properties: { n: { type: 'integer' } } };
export const eventConfig = { name: 'paid.v1', producerServiceId: 'Pay', schema };
export const destinationConfig = { serviceId: 'Shop', url: 'https://hooks.example/receive' };
export const workflowConfig = {
  name: 'checkout',
  trigger: 'paid.v1',
  steps: [
    { event: 'paid.v1', key: 'paid', producer: 'Pay', deadlineMs: 0 },
    { event: 'done.v1', key: 'done', producer: 'Shop', deadlineMs: 1000 },
  ],
  dependencies: [['paid', 'done']],
};
export function proof(secret, bytes) {
  const { challengeId, nonce } = JSON.parse(bytes);
  return createHmac('sha256', secret)
    .update('verify.' + challengeId + '.' + nonce)
    .digest('hex');
}
export async function listen(t, server) {
  server = server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  return 'http://127.0.0.1:' + server.address().port;
}
export async function fixture(t) {
  const scratch = join(process.cwd(), 'test', '.runs-' + process.pid);
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, 'hb-'));
  const searchPath = 'hb_test_' + randomUUID().replaceAll('-', '');
  const admin = new Pool({ connectionString: process.env.DATABASE_URL });
  await admin.query(`CREATE SCHEMA "${searchPath}"`);
  const db = await open({ searchPath });
  const cleanup = [];
  t.after(async () => {
    for (const fn of cleanup) await fn();
    await db.close();
    await admin.query(`DROP SCHEMA "${searchPath}" CASCADE`);
    await admin.end();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  });
  const keys = vault(randomBytes(32).toString('hex'));
  const ctx = { db, keys, searchPath, dir, cleanup, clock: Date.now(), calls: [], drop: 0 };
  const now = () => ctx.clock;
  const api = express();
  api.use((req, res, next) => {
    const end = res.end;
    res.end = function (...args) {
      ctx.calls.push({
        method: req.method,
        url: req.url,
        status: res.statusCode,
        body: req.body,
        authorization: req.headers.authorization,
        key: req.headers['idempotency-key'],
      });
      if (ctx.drop > 0) {
        ctx.drop--;
        return res.destroy();
      }
      return end.apply(this, args);
    };
    next();
  });
  api.use(createApp(db, { now, pageSize: 1 }));
  const baseURL = await listen(t, api);
  const clients = async (projectId, service = 'Pay') => {
    await provision(db, projectId, 'operator', ['Pay', 'Shop']);
    const pub = await issue(db, projectId, 'operator', service),
      mgmt = await issue(db, projectId, 'operator');
    const config = { baseURL, allowLocalHttp: true, maxRetries: 0, projectId };
    return {
      pub,
      mgmt,
      config,
      client: new Webhook({ ...config, apiKey: pub.apiKey }),
      admin: new WebhookAdmin({ ...config, apiKey: mgmt.apiKey }),
    };
  };
  Object.assign(ctx, await clients('A'), { now, clients, baseURL });
  ctx.raw = async (path, body, token = ctx.pub.apiKey, extra = {}) => {
    const r = await fetch(baseURL + '/v1/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...extra },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { ...(await r.json()), status: r.status };
  };
  ctx.setup = async (policy = {}, filter = {}) => {
    const { eventTypeId } = await ctx.admin.registerEvent(eventConfig);
    const { destinationId } = await ctx.admin.registerDestination(destinationConfig);
    const { secret } = await stage(db, keys, 'A', destinationId);
    await activate(db, 'A', destinationId);
    await ctx.admin.verifyDestination(destinationId);
    await worker(db, keys, {
      now,
      send: async (dest, bytes) => ({ status: 200, proof: proof(secret, bytes) }),
    }).verify();
    await ctx.admin.createSubscription({ eventTypeId, destinationId, retryPolicy: policy, filter });
    return { eventTypeId, destinationId, secret };
  };
  return ctx;
}
export async function rejects(p, status) {
  await assert.rejects(p, (e) => e.status === status);
}
