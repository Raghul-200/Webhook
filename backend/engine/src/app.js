import express from 'express';
import { check, digest, fields, found, iso, limit, object, Problem, segment, string } from './common.js';
import { authenticate } from './security.js';
import { register, destination, challenge, subscribe } from './catalog.js';
import { batch, publish, replay } from './publication.js';
import { createWorkflow, instanceView, publishWorkflow } from './workflows.js';

const root = '/v1/projects/:projectId';
const deliveries = '/v1/deliveries';

async function page(db, size, cursor, table, where, args, view) {
  const scope = digest(JSON.stringify([table, ...args])).slice(0, 24);
  const encode = (n) => Buffer.from(scope + ':' + n).toString('base64url');
  let start = 0;
  if (cursor !== undefined) {
    check(string(cursor, 128));
    start = Number(Buffer.from(cursor, 'base64url').toString().split(':')[1]);
    check(Number.isSafeInteger(start) && start > 0 && cursor === encode(start));
  }
  // Only internal table names and fixed SQL fragments are interpolated.
  const rows = await db.all(
    `SELECT seq,* FROM ${table} WHERE project=? ${where}
    AND seq>? ORDER BY seq LIMIT ?`,
    ...args,
    start,
    size + 1,
  );
  const more = rows.length > size;
  if (more) rows.pop();
  return { items: rows.map(view), nextCursor: more ? encode(rows.at(-1).seq) : null };
}
async function eventRow(db, p, eventId) {
  check(segment(eventId));
  return found(await db.one('SELECT createdAt FROM events WHERE project=? AND eventId=?', p, eventId));
}
function empty(b) {
  check(fields(b, []));
}

export function createApp(db, { now = Date.now, pageSize = 50 } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');
  app.enable('case sensitive routing');
  app.enable('strict routing');
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    check(/^\/[A-Za-z0-9_/-]+$/.test(req.path));
    check(req.method === 'GET' || req.method === 'POST');
    if (req.method === 'POST') check(req.is('application/json'));
    else check(!req.headers['transfer-encoding'] && !Number(req.headers['content-length']));
    next();
  });
  app.use(
    express.json({
      limit,
      inflate: false,
      verify(req, res, buf, encoding) {
        check(encoding === 'utf-8');
        new TextDecoder('utf-8', { fatal: true }).decode(buf);
        req.bytes = buf.length;
      },
    }),
  );
  app.get('/v1/health/live', (req, res) => {
    empty(req.query);
    res.json({ status: 'ok' });
  });

  function route(method, path, scope, status, queries, fn) {
    app[method](path, async (req, res) => {
      const { params, query, body } = req;
      check(
        Object.values(params).every(segment) &&
          fields(query, queries) &&
          Object.values(query).every((value) => string(value)),
      );
      check(
        (req.headersDistinct.authorization?.length ?? 0) <= 1 &&
          (req.headersDistinct['idempotency-key']?.length ?? 0) <= 1,
      );
      if (method === 'post') check(req.bytes && object(body));
      const execute = async () => {
        const auth = await authenticate(db, req.headers.authorization, params.projectId, scope);
        return await fn(auth.project, body, params, query, auth, req.headers['idempotency-key']);
      };
      const result = method === 'post' ? await db.tx(execute) : await execute();
      res.status(status).json(result);
    });
  }
  const post = (path, scope, status, fn) => route('post', path, scope, status, [], fn);
  const get = (path, scope, queries, fn) => route('get', path, scope, 200, queries, fn);

  post('/v1/events', 'events:publish', 202, (p, b, r, q, a, k) => publish(db, a, b, k, now()));
  post('/v1/events/batch', 'events:publish', 200, (p, b, r, q, a) => batch(db, a, b, now()));
  get('/v1/events/:eventId', 'events:read', [], async (p, b, { eventId }) => ({
    eventId,
    status: 'accepted',
    routingStatus: 'routed',
    createdAt: iso((await eventRow(db, p, eventId)).createdAt),
  }));
  get(deliveries, 'deliveries:read', ['eventId', 'cursor'], async (p, b, r, { eventId, cursor }) => {
    await eventRow(db, p, eventId);
    return await page(
      db,
      pageSize,
      cursor,
      'deliveries',
      'AND eventId=?',
      [p, eventId],
      ({ deliveryId, destinationId, status, attemptCount, due, replayOf }) => ({
        deliveryId,
        eventId,
        destinationId,
        status,
        attemptCount,
        replayOf,
        nextRetryAt: status === 'retry_scheduled' ? iso(due) : null,
      }),
    );
  });
  get(
    deliveries + '/:deliveryId/attempts',
    'deliveries:read',
    ['cursor'],
    async (p, b, { deliveryId }, { cursor }) => {
      found(await db.one('SELECT 1 FROM deliveries WHERE project=? AND deliveryId=?', p, deliveryId));
      return await page(
        db,
        pageSize,
        cursor,
        'attempts',
        'AND deliveryId=?',
        [p, deliveryId],
        ({
          attemptId,
          attemptNumber,
          httpStatus,
          startedAt,
          endedAt,
          outcome,
          errorCategory,
          nextRetryAt,
        }) => ({
          attemptId,
          attemptNumber,
          httpStatus,
          outcome,
          errorCategory,
          startedAt: iso(startedAt),
          endedAt: iso(endedAt),
          durationMs: endedAt == null ? null : endedAt - startedAt,
          nextRetryAt: iso(nextRetryAt),
        }),
      );
    },
  );
  post(deliveries + '/:deliveryId/replay', 'deliveries:replay', 202, (p, b, r, q, a, k) =>
    replay(db, a, r.deliveryId, b, k, now()),
  );
  post(root + '/event-types', 'catalog:write', 201, (p, b) => register(db, p, b));
  post(root + '/destinations', 'destinations:write', 201, (p, b) => destination(db, p, b));
  post(root + '/destinations/:destinationId/verify', 'destinations:write', 202, (p, b, r) => {
    empty(b);
    return challenge(db, p, r.destinationId, now());
  });
  post(root + '/subscriptions', 'subscriptions:write', 201, (p, b) => subscribe(db, p, b));
  post(root + '/workflows', 'workflows:write', 201, (p, b) => createWorkflow(db, p, b));
  post(root + '/workflows/:workflowId/publish', 'workflows:write', 200, (p, b, r) => {
    empty(b);
    return publishWorkflow(db, p, r.workflowId, now());
  });
  get(root + '/workflows', 'workflows:read', ['cursor'],   async (p, b, r, q) =>
  await page(
      db,
      pageSize,
      q.cursor,
      'workflows',
      '',
      [p],
      ({ workflowId, versionId, definition, publishedAt }) => ({
        workflowId,
        versionId,
        ...JSON.parse(definition),
        status: versionId ? 'published' : 'draft',
        publishedAt: iso(publishedAt),
      }),
    ),
  );
  get(
    root + '/workflow-instances',
    'workflows:read',
    ['correlationId', 'status', 'cursor'],
    async (p, b, r, q) => {
      const args = [p];
      let sql = '';
      if (q.correlationId) {
        sql += ' AND correlationId=?';
        args.push(q.correlationId);
      }
      if (q.status) {
        check(['running', 'completed', 'completed_late', 'overdue'].includes(q.status));
        sql += ' AND status=?';
        args.push(q.status);
      }
      return await page(db, pageSize, q.cursor, 'instances', sql, args, instanceView);
    },
  );
  get(root + '/workflow-instances/:instanceId', 'workflows:read', [], async (p, b, r) =>
    instanceView(
      found(await db.one('SELECT * FROM instances WHERE project=? AND instanceId=?', p, r.instanceId)),
    ),
  );

  app.use((req, res) =>
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Resource not found' } }),
  );
  app.use((err, req, res, next) => {
    if (err instanceof Problem) return res.status(err.status).json({ error: err.error });
    if (err.status === 413)
      return res.status(413).json({ error: { code: 'TOO_LARGE', message: 'Request exceeds 256 KiB' } });
    if (err.status >= 400 && err.status < 500)
      return res
        .status(400)
        .json({ error: { code: 'INVALID_REQUEST', message: 'Invalid JSON request' } });
    console.error('API operation failed', err.code ?? 'INTERNAL');
    res.status(503).json({ error: { code: 'UNAVAILABLE', message: 'Service temporarily unavailable' } });
  });
  return app;
}
