import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { readFile, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const sourcePath = process.argv[2];
if (!sourcePath || process.argv.length !== 3) {
  console.error('Usage: npm run import-sqlite -w backend -- <absolute-path-to-bridge.sqlite>');
  process.exit(2);
}
if (!process.env.DATABASE_URL || !/^[a-f0-9]{64}$/i.test(process.env.HB_MASTER_KEY ?? '')) {
  console.error('Set DATABASE_URL and the original 32-byte hex HB_MASTER_KEY before importing.');
  process.exit(2);
}

const tables = [
  'projects',
  'users',
  'memberships',
  'services',
  'credentials',
  'types',
  'destinations',
  'subscriptions',
  'receipts',
  'events',
  'deliveries',
  'attempts',
  'workflows',
  'observations',
  'instances',
  'dashboard_projects',
  'receiver_requests',
  'installation',
];
const sequenced = new Set(['deliveries', 'attempts', 'workflows', 'instances']);
const source = new DatabaseSync(resolve(sourcePath));
const target = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ...(process.env.PGOPTIONS && { options: process.env.PGOPTIONS }),
});
let client;

try {
  const integrity = source.prepare('PRAGMA integrity_check').get().integrity_check;
  if (integrity !== 'ok') throw new Error('SQLite integrity check failed');

  const current = source.prepare('PRAGMA user_version').get().user_version;
  if (current > 4) throw new Error('SQLite schema version is newer than this importer supports');
  if (current < 1) {
    source.exec(readFileSync(new URL('../migrations/001.sql', import.meta.url), 'utf8'));
    source.exec('PRAGMA user_version=1');
  }
  if (current < 2) {
    source.exec(readFileSync(new URL('../migrations/002.sql', import.meta.url), 'utf8'));
    source.prepare('INSERT INTO installation(id) VALUES(?)').run(randomUUID());
    source.exec('PRAGMA user_version=2');
  }
  if (current < 3) {
    source.exec(
      'ALTER TABLE dashboard_projects ADD COLUMN targetVersion INTEGER NOT NULL DEFAULT 0',
    );
    source.exec('PRAGMA user_version=3');
  }
  if (current < 4) {
    source.exec(readFileSync(new URL('../migrations/004.sql', import.meta.url), 'utf8'));
    source.exec('PRAGMA user_version=4');
  }

  const schema = await new Promise((ok, fail) =>
    readFile(new URL('../../src/db/migrations/007_hookbridge.sql', import.meta.url), 'utf8', (err, text) =>
      err ? fail(err) : ok(text),
    ),
  );
  client = await target.connect();
  await client.query('BEGIN');
  await client.query(schema);
  for (const table of tables.filter((name) => name !== 'installation')) {
    const result = await client.query(`SELECT count(*)::int AS count FROM "${table}"`);
    if (result.rows[0].count)
      throw new Error(`PostgreSQL table ${table} is not empty; import refused to merge data`);
  }

  const counts = {};
  for (const table of tables) {
    const rows = source.prepare(`SELECT rowid AS "__rowid", * FROM "${table}"`).all();
    counts[table] = rows.length;
    if (table === 'installation') await client.query('DELETE FROM installation');
    for (const row of rows) {
      const { __rowid, ...data } = row;
      if (sequenced.has(table)) data.seq = __rowid;
      const columns = Object.keys(data);
      const names = columns.map((column) => `"${column}"`).join(',');
      const values = columns.map((_, index) => `$${index + 1}`).join(',');
      const params = columns.map((column) => {
        const value = data[column];
        return column === 'rawBody' && value != null ? Buffer.from(value) : value;
      });
      await client.query(
        `INSERT INTO "${table}" (${names}) VALUES (${values})`,
        params,
      );
    }
    for (const table of sequenced)
      await client.query(
        `SELECT setval(pg_get_serial_sequence('"${table}"', 'seq'), COALESCE(max(seq), 0) + 1, false) FROM "${table}"`,
      );
  }
  if (!counts.installation)
    await client.query('INSERT INTO installation(id) VALUES($1)', [randomUUID()]);
  await client.query('COMMIT');
  console.info(
    'SQLite data imported to PostgreSQL:',
    Object.entries(counts)
      .filter(([, count]) => count)
      .map(([table, count]) => `${table}=${count}`)
      .join(', ') || 'no application records',
  );
} catch (error) {
  if (client) await client.query('ROLLBACK').catch(() => {});
  console.error('SQLite import failed:', error.message);
  process.exitCode = 1;
} finally {
  source.close();
  client?.release();
  await target.end();
}
