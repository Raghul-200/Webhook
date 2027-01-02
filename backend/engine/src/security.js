import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { check, conflict, digest, found, id, segment } from './common.js';

export const producer = ['events:publish', 'events:read', 'deliveries:read'];
export const manager = [
  'events:read',
  'deliveries:read',
  'deliveries:replay',
  'catalog:write',
  'destinations:write',
  'subscriptions:write',
  'workflows:write',
  'workflows:read',
];

export function provision(db, project, user, services) {
  return db.tx(() => provisionInTransaction(db, project, user, services));
}
export async function provisionInTransaction(db, project, user, services) {
  check([project, user, ...services].every(segment));
  await db.run('INSERT OR IGNORE INTO projects VALUES(?)', project);
  await db.run('INSERT OR IGNORE INTO users VALUES(?)', user);
  await db.run('INSERT OR IGNORE INTO memberships VALUES(?,?)', project, user);
  for (const service of services)
    await db.run('INSERT OR IGNORE INTO services VALUES(?,?)', project, service);
}
const generate = () => randomBytes(32).toString('base64url');

export async function issue(db, project, user, service = null, scopes = service ? producer : manager) {
  conflict(
    !(await db.one('SELECT 1 FROM dashboard_projects WHERE project=? AND retired IS NOT NULL', project)),
  );
  check(scopes.length && scopes.every((s) => (service ? producer : manager).includes(s)));
  const apiKey = generate(),
    keyId = id();
  await db.run(
    'INSERT INTO credentials VALUES(?,?,?,?,?,?,NULL)',
    keyId,
    digest(apiKey),
    project,
    user,
    service,
    JSON.stringify(scopes),
  );
  return { keyId, apiKey };
}
export async function revoke(db, project, keyId) {
  found(
    (await db.run(
      'UPDATE credentials SET revokedAt=? WHERE project=? AND keyId=? AND revokedAt IS NULL',
      Date.now(),
      project,
      keyId,
    )).changes,
  );
}
export function rotate(db, project, keyId) {
  return db.tx(async () => {
    const old = found(
      await db.one('SELECT * FROM credentials WHERE project=? AND keyId=?', project, keyId),
    );
    await revoke(db, project, keyId);
    return await issue(db, project, old.userId, old.serviceId, JSON.parse(old.scopes));
  });
}
export async function authenticate(db, header, project, scope) {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header)?.[1];
  const auth =
    token &&
    await db.one(
      `SELECT project,serviceId,keyId,scopes FROM credentials
    JOIN memberships USING(project,userId) WHERE digest=? AND revokedAt IS NULL`,
      digest(token),
    );
  check(auth, 401, 'UNAUTHORIZED', 'Invalid credentials');
  if (project) found(project === auth.project);
  check(JSON.parse(auth.scopes).includes(scope), 403, 'FORBIDDEN', 'Insufficient scope');
  return auth;
}

export function vault(key = process.env.HB_MASTER_KEY) {
  if (!/^[a-f0-9]{64}$/i.test(key ?? '')) throw new Error('Expected 32-byte hex HB_MASTER_KEY');
  const bytes = Buffer.from(key, 'hex');
  return {
    seal(secret, context) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', bytes, iv);
      cipher.setAAD(Buffer.from(context));
      const data = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
    },
    read(dest) {
      const data = Buffer.from(dest.currentKey, 'base64');
      const cipher = createDecipheriv('aes-256-gcm', bytes, data.subarray(0, 12));
      cipher.setAAD(Buffer.from(dest.project + '/' + dest.destinationId));
      cipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString('utf8');
    },
  };
}

// Stage first so receivers can accept both secrets before the signer switches.
export async function stage(db, keys, project, destinationId) {
  const secret = generate();
  const sealed = keys.seal(secret, project + '/' + destinationId);
  found(
    (await db.run(
      'UPDATE destinations SET stagedKey=? WHERE project=? AND destinationId=?',
      sealed,
      project,
      destinationId,
    )).changes,
  );
  return { secret };
}
export async function activate(db, project, destinationId) {
  conflict(
    (await db.run(
      `UPDATE destinations SET currentKey=stagedKey, stagedKey=NULL
    WHERE project=? AND destinationId=? AND stagedKey IS NOT NULL AND challengeId IS NULL`,
      project,
      destinationId,
    )).changes,
  );
}
