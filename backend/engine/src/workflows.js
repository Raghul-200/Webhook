import { check, conflict, fields, found, id, integer, iso, segment, string } from './common.js';

export async function createWorkflow(db, project, body) {
  const { name, trigger, steps, dependencies = [] } = body;
  check(
    fields(body, ['name', 'trigger', 'steps', 'dependencies']) &&
      string(name, 128) &&
      string(trigger, 128) &&
      Array.isArray(steps) &&
      integer(steps.length, 1, 100) &&
      Array.isArray(dependencies) &&
      dependencies.length <= 500,
  );
  const parents = new Map(),
    events = new Set();
  for (const s of steps) {
    check(
      fields(s, ['key', 'event', 'producer', 'deadlineMs']) &&
        segment(s.key) &&
        string(s.event, 128) &&
        segment(s.producer) &&
        integer(s.deadlineMs, 0, 31536000000) &&
        !parents.has(s.key) &&
        !events.has(s.event),
    );
    found(
      await db.one(
        'SELECT 1 FROM types WHERE project=? AND name=? AND producerServiceId=?',
        project,
        s.event,
        s.producer,
      ),
    );
    parents.set(s.key, new Set());
    events.add(s.event);
  }
  const root = steps.find((s) => s.event === trigger);
  check(root);
  for (const edge of dependencies) {
    check(Array.isArray(edge) && edge.length === 2);
    const [a, b] = edge;
    check(parents.has(a) && parents.has(b) && b !== root.key && !parents.get(b).has(a));
    parents.get(b).add(a);
  }
  const sorted = [];
  while (parents.size) {
    const next = [...parents.keys()].find((k) => !parents.get(k).size);
    check(next, 400, 'INVALID_DAG', 'Cyclic dependencies');
    sorted.push(steps.find((s) => s.key === next));
    parents.delete(next);
    for (const set of parents.values()) set.delete(next);
  }
  const workflowId = id();
  const definition = JSON.stringify({ name, trigger, steps: sorted, dependencies });
  conflict(
    (await db.run(
      'INSERT OR IGNORE INTO workflows(project,workflowId,name,definition) VALUES(?,?,?,?)',
      project,
      workflowId,
      name,
      definition,
    )).changes,
  );
  return { workflowId, status: 'draft' };
}

export async function publishWorkflow(db, project, workflowId, now) {
  const row = found(
    await db.one('SELECT versionId FROM workflows WHERE project=? AND workflowId=?', project, workflowId),
  );
  const versionId = row.versionId ?? id();
  if (!row.versionId)
    await db.run(
      'UPDATE workflows SET versionId=?,publishedAt=? WHERE project=? AND workflowId=?',
      versionId,
      now,
      project,
      workflowId,
    );
  return { workflowId, versionId, status: 'published' };
}

async function refresh(db, instance, now) {
  const { project, versionId, correlationId, startedAt, instanceId } = instance;
  const { steps, dependencies } = JSON.parse(
    (await db.one('SELECT definition FROM workflows WHERE project=? AND versionId=?', project, versionId))
      .definition,
  );
  const seen = new Map(
    (await db.all(
      'SELECT * FROM observations WHERE project=? AND versionId=? AND correlationId=?',
      project,
      versionId,
      correlationId,
    )).map((o) => [o.step, o]),
  );
  const complete = new Set();
  let missed = false,
    next = null;
  const state = steps.map(({ key, event, deadlineMs }) => {
    const obs = seen.get(key);
    const due = deadlineMs ? startedAt + deadlineMs : null;
    const late = due != null && (obs ? obs.observedAt > due : now >= due);
    if (late) missed = true;
    if (!obs && due > now) next = Math.min(next ?? due, due);
    const ready = dependencies.every(([a, b]) => b !== key || complete.has(a));
    if (obs && ready) complete.add(key);
    return {
      key,
      event,
      eventId: obs?.eventId ?? null,
      causationId: obs?.causationId ?? null,
      observedAt: iso(obs?.observedAt),
      deadlineAt: iso(due),
      late,
      status: obs ? (ready ? 'observed' : 'blocked') : late ? 'overdue' : 'waiting',
    };
  });
  const status =
    complete.size === steps.length
      ? missed
        ? 'completed_late'
        : 'completed'
      : missed
        ? 'overdue'
        : 'running';
  await db.run(
    'UPDATE instances SET steps=?,status=?,nextDeadline=? WHERE project=? AND instanceId=?',
    JSON.stringify(state),
    status,
    next,
    project,
    instanceId,
  );
}

// Observations can arrive before the trigger. Only a trigger creates an instance.
export async function observe(db, project, envelope, now) {
  const { event, correlationId, causationId, eventId } = envelope;
  if (!correlationId) return;
  for (const row of await db.all(
    'SELECT versionId,definition FROM workflows WHERE project=? AND versionId IS NOT NULL',
    project,
  )) {
    const { trigger, steps } = JSON.parse(row.definition);
    const step = steps.find((s) => s.event === event);
    if (!step) continue;
    const args = [project, row.versionId, correlationId];
    await db.run(
      'INSERT OR IGNORE INTO observations VALUES(?,?,?,?,?,?,?)',
      ...args,
      step.key,
      eventId,
      now,
      causationId,
    );
    if (trigger === event)
      await db.run(
        `INSERT OR IGNORE INTO instances
      (project,versionId,correlationId,instanceId,startedAt,status,steps) VALUES(?,?,?,?,?,'running','[]')`,
        ...args,
        id(),
        now,
      );
    const current = await db.one(
      'SELECT * FROM instances WHERE project=? AND versionId=? AND correlationId=?',
      ...args,
    );
    if (current) await refresh(db, current, now);
  }
}
export async function deadlines(db, now) {
  for (const row of await db.all(
    'SELECT * FROM instances WHERE nextDeadline<=? ORDER BY nextDeadline LIMIT 100',
    now,
  ))
    await refresh(db, row, now);
}
export function instanceView(row) {
  const { instanceId, versionId, correlationId, status, steps, startedAt } = row;
  return {
    instanceId,
    versionId,
    correlationId,
    status,
    steps: JSON.parse(steps),
    startedAt: iso(startedAt),
  };
}
