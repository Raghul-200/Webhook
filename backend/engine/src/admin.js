import { open } from './db.js';
import { provision, issue, rotate, revoke, vault, stage, activate } from './security.js';
import { check, digest } from './common.js';

const [command, project, arg, ...rest] = process.argv.slice(2);
const db = await open();
try {
  const commands = {
    provision: () => provision(db, project, arg, rest),
    issue: () =>
      issue(
        db,
        project,
        arg,
        rest[0] === '-' ? null : rest[0],
        rest.length > 1 ? rest.slice(1) : undefined,
      ),
    rotate: () => rotate(db, project, arg),
    revoke: () => revoke(db, project, arg),
    stage: () => stage(db, vault(), project, arg),
    activate: () => activate(db, project, arg),
    inspect: async () => ({
      types: await db.all(
        'SELECT eventTypeId,name,producerServiceId,schema FROM types WHERE project=?',
        project,
      ),
      destinations: (await db.all(
          `SELECT destinationId,serviceId,status,challengeId,timeoutMs,url,
        currentKey IS NOT NULL AS provisioned, stagedKey IS NOT NULL AS staged FROM destinations WHERE project=?`,
          project,
        ))
        .map(({ url, ...d }) => ({ ...d, origin: new URL(url).origin, urlSHA256: digest(url) })),
      subscriptions: await db.all('SELECT * FROM subscriptions WHERE project=?', project),
      workflows: await db.all('SELECT workflowId,name,versionId FROM workflows WHERE project=?', project),
      credentials: await db.all(
        'SELECT keyId,userId,serviceId,scopes,revokedAt FROM credentials WHERE project=?',
        project,
      ),
    }),
  };
  check(project && Object.hasOwn(commands, command));
  console.log(JSON.stringify((await commands[command]()) ?? { ok: true }, null, 2));
} catch {
  console.error('Administration failed. Check command, identifiers and configuration.');
  process.exitCode = 1;
} finally {
  await db.close();
}
