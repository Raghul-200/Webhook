import { setTimeout as sleep } from 'node:timers/promises';
import { open } from './db.js';
import { vault } from './security.js';
import { worker } from './worker.js';

import { approved } from './approvals.js';
const configured = Boolean(process.env.HB_EGRESS_HOSTS?.trim());
let sending = false;
const db = await open();
const runner = worker(db, vault());
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    stopping = true;
  });
async function loop(action, delay) {
  while (!stopping) {
    try {
      if (!(await action())) await sleep(delay);
    } catch (err) {
      console.error('Worker operation failed', err.code ?? 'INTERNAL');
      await sleep(1000);
    }
  }
}
async function heartbeat() {
  sending = configured || await approved(db);
  await db.run('UPDATE installation SET workerAt=?, sending=?', Date.now(), Number(sending));
}
await Promise.all([
  loop(heartbeat, 5000),
  loop(runner.recover, 500),
  loop(() => sending && runner.verify(), 500),
  ...Array.from({ length: 4 }, () => loop(() => sending && runner.deliver(), 250)),
]);
await db.close();
