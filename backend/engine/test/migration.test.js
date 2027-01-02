import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Pool } from 'pg';
import { config } from 'dotenv';
import { open } from '../src/db.js';

config({ path: new URL('../../.env', import.meta.url), quiet: true });

test('SQLite v4 import preserves engine state, encrypted keys and installation identity', async (t) => {
  const searchPath = 'hb_import_' + randomUUID().replaceAll('-', '');
  const admin = new Pool({ connectionString: process.env.DATABASE_URL });
  await admin.query(`CREATE SCHEMA "${searchPath}"`);
  const db = await open({ searchPath });
  const scratch = join(process.cwd(), 'test', '.runs-' + process.pid);
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, 'import-'));
  const path = join(dir, 'legacy.sqlite');
  t.after(async () => {
    await db.close();
    await admin.query(`DROP SCHEMA "${searchPath}" CASCADE`);
    await admin.end();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  });
  const source = new DatabaseSync(path);
  const migration = (name) =>
    readFileSync(new URL('../migrations/' + name, import.meta.url), 'utf8');
  source.exec(migration('001.sql'));
  source.exec(migration('002.sql'));
  source.exec('ALTER TABLE dashboard_projects ADD COLUMN targetVersion INTEGER NOT NULL DEFAULT 0');
  source.exec(migration('004.sql'));
  source.exec('PRAGMA user_version=4');

  const insert = (sql, values) => source.prepare(sql).run(...values);
  const project = 'legacy',
    owner = 'operator',
    service = 'service-1',
    eventType = 'type',
    destination = 'destination',
    event = 'event',
    delivery = 'delivery',
    installation = randomUUID();
  insert('INSERT INTO projects VALUES(?)', [project]);
  insert('INSERT INTO users VALUES(?)', [owner]);
  insert('INSERT INTO memberships VALUES(?,?)', [project, owner]);
  insert('INSERT INTO services VALUES(?,?)', [project, service]);
  insert('INSERT INTO credentials VALUES(?,?,?,?,?,?,?)', [
    'key',
    createHash('sha256').update('legacy-token').digest('hex'),
    project,
    owner,
    service,
    '["events:publish"]',
    null,
  ]);
  insert('INSERT INTO types VALUES(?,?,?,?,?)', [
    project,
    eventType,
    'test.v1',
    service,
    '{"type":"object"}',
  ]);
  insert(`INSERT INTO destinations
    (project,destinationId,serviceId,url,timeoutMs,status,currentKey)
    VALUES(?,?,?,?,?,'verified',?)`, [
    project,
    destination,
    service,
    'https://hooks.example/receive',
    5000,
    'encrypted-signing-key',
  ]);
  insert('INSERT INTO subscriptions VALUES(?,?,?,?,?,?)', [
    project,
    'subscription',
    eventType,
    destination,
    '{}',
    '{"maxAttempts":5}',
  ]);
  insert('INSERT INTO receipts VALUES(?,?,?,?,?,?)', [
    project,
    'publish',
    service,
    'once',
    'fingerprint',
    '{"eventId":"event"}',
  ]);
  insert('INSERT INTO events VALUES(?,?,?,?,?,?,?)', [
    project,
    event,
    eventType,
    'correlation',
    null,
    Buffer.from('{"event":"test.v1"}'),
    1000,
  ]);
  insert(`INSERT INTO deliveries
    (project,deliveryId,eventId,destinationId,status,attemptCount,due,lease,leaseUntil,policy)
    VALUES(?,?,?,?,?,?,?,?,?,?)`, [
    project,
    delivery,
    event,
    destination,
    'delivered',
    1,
    null,
    null,
    null,
    '{"maxAttempts":5}',
  ]);
  insert(`INSERT INTO attempts
    (project,deliveryId,attemptId,attemptNumber,startedAt,endedAt,httpStatus,outcome)
    VALUES(?,?,?,?,?,?,?,?)`, [project, delivery, 'attempt', 1, 1000, 1100, 204, 'acknowledged']);
  insert(`INSERT INTO workflows
    (project,workflowId,name,definition,versionId,publishedAt) VALUES(?,?,?,?,?,?)`, [
    project,
    'workflow',
    'legacy workflow',
    '{"trigger":"test.v1","steps":[],"dependencies":[]}',
    'version',
    1000,
  ]);
  insert('INSERT INTO observations VALUES(?,?,?,?,?,?,?)', [
    project,
    'version',
    'correlation',
    'root',
    event,
    1100,
    null,
  ]);
  insert(`INSERT INTO instances
    (project,instanceId,versionId,correlationId,startedAt,status,steps)
    VALUES(?,?,?,?,?,?,?)`, [project, 'instance', 'version', 'correlation', 1000, 'completed', '[]']);
  insert(`INSERT INTO receiver_requests
    (requestId,project,destinationId,requestedAt,status) VALUES(?,?,?,?,?)`, [
    'request',
    project,
    destination,
    1000,
    'approved',
  ]);
  insert('INSERT INTO dashboard_projects VALUES(?,?,?,?)', [
    project,
    owner,
    null,
    3,
  ]);
  insert('INSERT INTO installation(id,workerAt,sending) VALUES(?,?,?)', [
    installation,
    1000,
    1,
  ]);
  source.close();

  execFileSync(
    process.execPath,
    [fileURLToPath(new URL('../scripts/import-sqlite.js', import.meta.url)), path],
    {
      env: {
        ...process.env,
        PGOPTIONS: `-c search_path=${searchPath}`,
        HB_MASTER_KEY: randomBytes(32).toString('hex'),
      },
      stdio: 'pipe',
    },
  );
  assert.equal((await db.one('SELECT id FROM installation')).id, installation);
  assert.equal((await db.one('SELECT currentKey FROM destinations')).currentKey, 'encrypted-signing-key');
  assert.deepEqual((await db.one('SELECT rawBody FROM events')).rawBody, Buffer.from('{"event":"test.v1"}'));
  assert.equal((await db.one('SELECT seq FROM deliveries')).seq, 1);
  assert.equal((await db.one('SELECT targetVersion FROM dashboard_projects')).targetVersion, 3);
  for (const table of [
    'credentials',
    'subscriptions',
    'receipts',
    'attempts',
    'workflows',
    'observations',
    'instances',
    'receiver_requests',
  ])
    assert.equal((await db.one(`SELECT count(*) AS n FROM ${table}`)).n, 1, table);
});
