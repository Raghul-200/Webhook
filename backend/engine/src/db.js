import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { AsyncLocalStorage } from 'node:async_hooks';

pg.types.setTypeParser(20, Number);

function postgres(sql) {
  let index = 0;
  const ignore = /\bINSERT OR IGNORE INTO\b/i.test(sql);
  let text = sql
    .replace(/\bINSERT OR IGNORE INTO\b/gi, 'INSERT INTO')
    .replace(/(?<!["'])\b([a-z][a-zA-Z0-9]*[A-Z][a-zA-Z0-9]*)\b(?!["'])/g, '"$1"')
    .replace(/\?/g, () => `$${++index}`)
    .trimEnd();
  if (ignore && !/\bON CONFLICT\b/i.test(text))
    text = text.replace(/;\s*$/, '') + ' ON CONFLICT DO NOTHING';
  return text;
}

export async function open({ connectionString = process.env.DATABASE_URL, searchPath } = {}) {
  if (!connectionString) throw new Error('DATABASE_URL required');
  if (searchPath && !/^[a-zA-Z0-9_]+$/.test(searchPath))
    throw new Error('Invalid PostgreSQL schema name');
  const pool = new pg.Pool({
    connectionString,
    ...((searchPath || process.env.PGOPTIONS) && {
      options: searchPath ? `-c search_path=${searchPath}` : process.env.PGOPTIONS,
    }),
  });
  const transactions = new AsyncLocalStorage();
  pool.on('error', (err) => console.error('[engine database]', err.message));
  const query = async (sql, args = []) => {
    const result = await (transactions.getStore() ?? pool).query(postgres(sql), args);
    return result;
  };
  const store = {
    async one(sql, ...args) {
      return (await query(sql, args)).rows[0];
    },
    async all(sql, ...args) {
      return (await query(sql, args)).rows;
    },
    async run(sql, ...args) {
      const result = await query(sql, args);
      return { changes: result.rowCount };
    },
    async tx(fn) {
      const parent = transactions.getStore();
      const client = parent ?? (await pool.connect());
      const savepoint = 'hb_nested_' + randomUUID().replaceAll('-', '');
      try {
        await client.query(parent ? `SAVEPOINT ${savepoint}` : 'BEGIN');
        const value = await transactions.run(client, fn);
        await client.query(parent ? `RELEASE SAVEPOINT ${savepoint}` : 'COMMIT');
        return value;
      } catch (err) {
        await client.query(parent ? `ROLLBACK TO SAVEPOINT ${savepoint}` : 'ROLLBACK');
        throw err;
      } finally {
        if (!parent) client.release();
      }
    },
    close: () => pool.end(),
  };

  await store.tx(async () => {
    await query(
      await readFile(new URL('../../src/db/migrations/007_hookbridge.sql', import.meta.url), 'utf8'),
    );
    await query(
      'INSERT INTO installation(id) VALUES(?) ON CONFLICT DO NOTHING',
      [randomUUID()],
    );
  });
  return store;
}
