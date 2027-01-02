import { open } from './db.js';
import { createApp } from './app.js';

const db = await open();
const server = createApp(db).listen(Number(process.env.PORT ?? 3000), '127.0.0.1', () =>
  console.log('HookBridge listening on loopback port', server.address().port),
);
server.requestTimeout = 15000;
server.headersTimeout = 10000;
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => server.close(async () => await db.close()));
