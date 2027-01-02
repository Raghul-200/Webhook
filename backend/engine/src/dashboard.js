import { requests, decide, requestAccess } from './approvals.js';
import { open } from './db.js';
import { configure } from './settings.js';
import { createApp } from './app.js';
import { check, conflict, found, Problem, segment } from './common.js';
import { provisionInTransaction, issue, revoke, stage, activate, vault } from './security.js';
import { destinationURL, allowedTarget } from './egress.js';
import { destination, challenge, register, subscribe } from './catalog.js';
import { replay } from './publication.js';

export { Problem };

// Inputs are the authenticated owner and ordered URLs read from PostgreSQL.
// Only the server can select a tenant, receiver URL or credential scope.
function endpoints(urls, hosts) {
  return urls.map((url, index) => {
    const serviceId = 'service-' + (index + 1);
    let receiver = true,
      allowed = false;
    try {
      allowed = allowedTarget(hosts, destinationURL(url));
    } catch {
      receiver = false;
    }
    return { serviceId, url, receiver, allowed };
  });
}
async function workerState(db) {
  const { workerAt, sending } = await db.one('SELECT workerAt,sending FROM installation');
  return !workerAt || Date.now() - workerAt > 20000 ? 'offline' : sending ? 'running' : 'paused';
}
async function snapshot(db, project, services) {
  const destinations = await db.all(
    `SELECT serviceId,destinationId,url,status,challengeId IS NOT NULL AS verifying,
    currentKey IS NOT NULL AS active,stagedKey IS NOT NULL AS staged FROM destinations WHERE project=?`,
    project,
  );
  const keys = await db.all(
    'SELECT keyId,serviceId FROM credentials WHERE project=? AND revokedAt IS NULL',
    project,
  );
  return {
    project,
    worker: await workerState(db),
    services: services.map(({ serviceId, url, receiver, allowed, approval }) => {
      const dest = destinations.find((d) => d.url === url && d.serviceId === serviceId);
      return {
        serviceId,
        allowed,
        approval,
        receiver,
        keys: keys.filter((k) => k.serviceId === serviceId).map((k) => k.keyId),
        destinationId: dest?.destinationId,
        staged: !!dest?.staged,
        status: !receiver
          ? 'sender only'
          : dest?.verifying
            ? 'verifying'
            : !dest?.active
              ? 'setup required'
              : dest.status,
      };
    }),
    events: await db.all(
      'SELECT name,producerServiceId FROM types WHERE project=? ORDER BY name',
      project,
    ),
    routes: await db.all(
      `SELECT s.subscriptionId,t.name,t.producerServiceId,d.serviceId AS receiver
      FROM subscriptions s JOIN types t USING(project,eventTypeId) JOIN destinations d USING(project,destinationId)
      WHERE s.project=? ORDER BY t.name,d.serviceId`,
      project,
    ),
    recent: await db.all(
      `SELECT e.eventId,t.name,e.createdAt,r.serviceId,d.deliveryId,d.status,d.attemptCount,d.due,
      a.httpStatus,a.errorCategory FROM events e JOIN types t USING(project,eventTypeId)
      LEFT JOIN deliveries d USING(project,eventId) LEFT JOIN destinations r USING(project,destinationId)
      LEFT JOIN attempts a ON a.project=d.project AND a.deliveryId=d.deliveryId AND a.attemptNumber=d.attemptCount
      WHERE e.project=? ORDER BY e.createdAt DESC,d.seq DESC LIMIT 30`,
      project,
    ),
    workflows: await db.all(
      `SELECT w.name,w.versionId,i.status,count(i.instanceId) AS instances
      FROM workflows w LEFT JOIN instances i USING(project,versionId)
      WHERE w.project=? GROUP BY w.project,w.workflowId,i.status`,
      project,
    ),
  };
}
// Service IDs are positional. A changed target must never inherit another
// receiver's secret, verification, pending deliveries or publisher credentials.
async function reconfigure(db, project, owner, services, previous) {
  const changed = previous
    .map((url, i) => ({ url, serviceId: 'service-' + (i + 1), index: i }))
    .filter(({ url, index }) => url !== services[index]?.url);
  for (const { serviceId, url } of changed) {
    await db.run(
      'UPDATE credentials SET revokedAt=? WHERE project=? AND serviceId=? AND revokedAt IS NULL',
      Date.now(),
      project,
      serviceId,
    );
    const old = await db.one(
      'SELECT destinationId FROM destinations WHERE project=? AND serviceId=? AND url=?',
      project,
      serviceId,
      url,
    );
    if (!old) continue;
    await db.run(
      'DELETE FROM subscriptions WHERE project=? AND destinationId=?',
      project,
      old.destinationId,
    );
    await db.run(
      "UPDATE deliveries SET status='cancelled',due=NULL WHERE project=? AND destinationId=? AND status IN ('queued','retry_scheduled')",
      project,
      old.destinationId,
    );
    await db.run(
      "UPDATE destinations SET status='retired',url='retired:'||destinationId,currentKey=NULL,stagedKey=NULL,challengeId=NULL,expires=NULL WHERE project=? AND destinationId=?",
      project,
      old.destinationId,
    );
  }
  await provisionInTransaction(
    db,
    project,
    owner,
    services.map((s) => s.serviceId),
  );
  for (const { serviceId, url, receiver } of services) {
    if (
      receiver &&
      !(await db.one(
        'SELECT 1 FROM destinations WHERE project=? AND serviceId=? AND url=?',
        project,
        serviceId,
        url,
      ))
    )
      await destination(db, project, { serviceId, url });
  }
}
async function operate(db, keys, project, owner, services, cmd) {
  const { action, serviceId } = cmd;
  if (action === 'connect') return;
  if (action === 'replay') {
    found(
      await db.one(
        "SELECT 1 FROM deliveries WHERE project=? AND deliveryId=? AND status='dead_letter'",
        project,
        cmd.deliveryId,
      ),
    );
    await replay(
      db,
      { project, keyId: owner },
      cmd.deliveryId,
      { reason: cmd.reason },
      cmd.key,
      Date.now(),
    );
    return;
  }
  if (action === 'unsubscribe') {
    found(
      (await db.run(
        'DELETE FROM subscriptions WHERE project=? AND subscriptionId=?',
        project,
        cmd.subscriptionId,
      )).changes,
    );
    return;
  }
  const svc = found(services.find((s) => s.serviceId === serviceId));
  if (action === 'issue') {
    // Permit overlap while rotating. Never return existing raw keys.
    check(
      (await db.one(
        'SELECT count(*) n FROM credentials WHERE project=? AND serviceId=? AND revokedAt IS NULL',
        project,
        serviceId,
      )).n < 2,
      409,
      'KEY_LIMIT',
      'Revoke a previous key before issuing another.',
    );
    return await issue(db, project, owner, serviceId, ['events:publish']);
  }
  if (action === 'revoke') {
    found(
      await db.one(
        'SELECT 1 FROM credentials WHERE project=? AND serviceId=? AND keyId=?',
        project,
        serviceId,
        cmd.keyId,
      ),
    );
    await revoke(db, project, cmd.keyId);
    return;
  }
  check(svc.receiver, 409, 'SENDER_ONLY', 'This address can only send events.');
  const dest = await db.one(
    'SELECT * FROM destinations WHERE project=? AND serviceId=? AND url=?',
    project,
    serviceId,
    svc.url,
  );
  // Projects connected before private HTTP support have only a sender identity.
  // Create their receiver on first stage without changing URLs or publish keys.
  if (action === 'requestApproval') {
    check(!svc.allowed, 409, 'ALREADY_ALLOWED', 'Receiver already approved.');
    const target = dest ?? (await destination(db, project, { serviceId, url: svc.url }));
    await requestAccess(db, project, target.destinationId);
    svc.approval = 'pending';
    return;
  }
  if (!dest && action === 'stage') {
    const created = await destination(db, project, { serviceId, url: svc.url });
    return await stage(db, keys, project, created.destinationId);
  }
  found(dest);
  const { destinationId } = dest;
  if (action === 'stage') {
    conflict(!dest.challengeId);
    return await stage(db, keys, project, destinationId);
  }
  check(svc.allowed, 409, 'HOST_BLOCKED', 'Request approval for this receiver in Services first.');
  if (action === 'verify') {
    if (dest.stagedKey) await activate(db, project, destinationId);
    if (dest.status !== 'verified') await challenge(db, project, destinationId, Date.now());
    return;
  }
  check(action === 'subscribe' && services.some((s) => s.serviceId === cmd.producerServiceId));
  check(dest.status === 'verified', 409, 'PENDING', 'Verify the receiver before subscribing.');
  const { name, producerServiceId } = cmd;
  const type = await db.one(
    'SELECT eventTypeId,producerServiceId FROM types WHERE project=? AND name=?',
    project,
    name,
  );
  check(
    !type || type.producerServiceId === producerServiceId,
    409,
    'PRODUCER_CONFLICT',
    'This event belongs to another producer.',
  );
  const { eventTypeId } =
    type ??
    await register(db, project, { name, producerServiceId, schema: cmd.schema ?? { type: 'object' } });
  if (
    !(await db.one(
      'SELECT 1 FROM subscriptions WHERE project=? AND eventTypeId=? AND destinationId=?',
      project,
      eventTypeId,
      destinationId,
    ))
  )
    await subscribe(db, project, { eventTypeId, destinationId });
}

export async function createBridge() {
  configure();
  const db = await open(),
    keys = vault();
  const hosts = new Set(
    (process.env.HB_EGRESS_HOSTS ?? '')
      .toLowerCase()
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean),
  );
  const installation = (await db.one('SELECT id FROM installation')).id;
  return {
    api: createApp(db),
    installation,
    close: db.close,
    decide(actor, cmd) {
      return decide(db, hosts, actor, cmd);
    },
    async overview() {
      return {
        worker: await workerState(db),
        hosts: [...hosts],
        approvals: await requests(db),
        projects: (await db.one('SELECT count(*) n FROM dashboard_projects WHERE retired IS NULL')).n,
        events: (await db.one(
          'SELECT count(*) n FROM events JOIN dashboard_projects USING(project) WHERE retired IS NULL',
        )).n,
        receivers: (await db.one(
          "SELECT count(*) n FROM destinations JOIN dashboard_projects USING(project) WHERE retired IS NULL AND status='verified'",
        )).n,
        totals: await db.all(
          'SELECT status,count(*) AS n FROM deliveries JOIN dashboard_projects USING(project) WHERE retired IS NULL GROUP BY status',
        ),
        failures:
          await db.all(`SELECT d.project,d.deliveryId,d.attemptCount,a.httpStatus,a.errorCategory,a.endedAt
          FROM deliveries d JOIN attempts a USING(project,deliveryId)
          JOIN dashboard_projects p USING(project)
          WHERE p.retired IS NULL AND d.status='dead_letter' AND a.attemptNumber=d.attemptCount
          AND NOT EXISTS(SELECT 1 FROM deliveries r WHERE r.project=d.project AND r.replayOf=d.deliveryId)
          ORDER BY a.endedAt DESC LIMIT 50`),
      };
    },
    async retry(actor, cmd) {
      check(segment(cmd.project));
      return await db.tx(async () => {
        found(
          await db.one(
            "SELECT 1 FROM deliveries JOIN dashboard_projects USING(project) WHERE retired IS NULL AND project=? AND deliveryId=? AND status='dead_letter'",
            cmd.project,
            cmd.deliveryId,
          ),
        );
        return await replay(
          db,
          { project: cmd.project, keyId: actor },
          cmd.deliveryId,
          { reason: cmd.reason },
          cmd.key,
          Date.now(),
        );
      });
    },
    async manage({ id, owner, endpoints: urls, version }, cmd) {
      const project = 'web_' + id;
      const services = endpoints(urls, hosts);
      return await db.tx(async () => {
        await db.run(
          'SELECT pg_advisory_xact_lock(hashtextextended(?, 0))',
          'dashboard:' + project,
        );
        const link = await db.one(
          'SELECT owner,retired,targetVersion FROM dashboard_projects WHERE project=? FOR UPDATE',
          project,
        );
        if (!link) {
          conflict(!(await db.one('SELECT 1 FROM projects WHERE project=?', project)));
          check(
            ['connect', 'retire', 'reconfigure'].includes(cmd.action),
            409,
            'NOT_CONNECTED',
            'Connect this project to start routing events.',
          );
          await provisionInTransaction(
            db,
            project,
            owner,
            services.map((s) => s.serviceId),
          );
          await db.run(
            'INSERT INTO dashboard_projects(project,owner,targetVersion) VALUES(?,?,?)',
            project,
            owner,
            version,
          );
          if (cmd.action === 'connect')
            for (const { receiver, serviceId, url } of services)
              if (receiver) await destination(db, project, { serviceId, url });
        } else found(link.owner === owner);
        if (cmd.action === 'reconfigure') {
          conflict(!link?.retired && (!link || link.targetVersion <= version));
          await reconfigure(db, project, owner, services, cmd.previous);
          await db.run('UPDATE dashboard_projects SET targetVersion=? WHERE project=?', version, project);
          return;
        }
        if (cmd.action === 'retire') {
          // A tombstone also fences delayed connect requests after dashboard deletion.
          await db.run('UPDATE dashboard_projects SET retired=? WHERE project=?', Date.now(), project);
          await db.run(
            'UPDATE credentials SET revokedAt=? WHERE project=? AND revokedAt IS NULL',
            Date.now(),
            project,
          );
          await db.run(
            "UPDATE destinations SET status='retired',url='retired:'||destinationId,currentKey=NULL,stagedKey=NULL,challengeId=NULL,expires=NULL WHERE project=?",
            project,
          );
          await db.run(
            "UPDATE deliveries SET status='cancelled',due=NULL WHERE project=? AND status IN ('queued','retry_scheduled')",
            project,
          );
          await db.run('DELETE FROM subscriptions WHERE project=?', project);
          return;
        }
        conflict(!link?.retired && (!link || link.targetVersion === version));
        found(await db.one('SELECT 1 FROM memberships WHERE project=? AND userId=?', project, owner));
        const access = await db.all(
          `SELECT d.serviceId,d.url,r.status FROM receiver_requests r
         JOIN destinations d USING(project,destinationId) WHERE r.project=? AND d.status!='retired'`,
          project,
        );
        for (const svc of services) {
          if (!svc.receiver) continue;
          svc.approval = svc.allowed
            ? 'configured'
            : access.find((r) => r.serviceId === svc.serviceId && r.url === svc.url)?.status;
          if (svc.approval === 'approved') svc.allowed = true;
        }
        const issued =
          cmd.action === 'status' ? undefined : await operate(db, keys, project, owner, services, cmd);
        return { ...await snapshot(db, project, services), issued };
      });
    },
  };
}
