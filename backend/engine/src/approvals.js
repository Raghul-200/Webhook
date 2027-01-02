import { check, found, id } from './common.js';
import { destinationURL, allowedTarget } from './egress.js';

const active = ` FROM receiver_requests r JOIN destinations d USING(project,destinationId)
  JOIN dashboard_projects p USING(project)
  WHERE p.retired IS NULL AND d.status!='retired'`;

export function requests(db) {
  return db.all(`SELECT r.requestId,r.project,d.serviceId,d.url,r.status,r.requestedAt,r.decidedAt,p.owner
 ${active} ORDER BY r.requestedAt DESC`);
}

export async function approved(db, target) {
  if (!target) return !!(await db.one(`SELECT 1 ${active} AND r.status='approved' LIMIT 1`));
  return !!(await db.one(
    `SELECT 1 ${active} AND r.status='approved' AND r.project=? AND r.destinationId=? AND d.url=?`,
    target.project,
    target.destinationId,
    target.url,
  ));
}

export function requestAccess(db, project, destinationId) {
  return db.run(
    `INSERT INTO receiver_requests(requestId,project,destinationId,requestedAt,status)
 VALUES(?,?,?,?,'pending') ON CONFLICT(project,destinationId) DO UPDATE SET
 requestId=excluded.requestId,requestedAt=excluded.requestedAt,status='pending',actor=NULL,decidedAt=NULL
 WHERE receiver_requests.status IN ('rejected','revoked')`,
    id(),
    project,
    destinationId,
    Date.now(),
  );
}

export function decide(db, hosts, actor, { requestId, action }) {
  return db.tx(async () => {
    const row = found(
      await db.one(
        `SELECT r.project,r.destinationId,r.status,d.url ${active} AND requestId=? FOR UPDATE OF r`,
        requestId,
      ),
    );
    check(
      row.status === (action === 'revoke' ? 'approved' : 'pending'),
      409,
      'STALE',
      'Request already changed. Refresh the list.',
    );
    if (action === 'approve') {
      const target = destinationURL(row.url);
      check(
        !allowedTarget(hosts, target),
        409,
        'STATIC',
        'This receiver is already approved by server configuration.',
      );
    }
    const status = { approve: 'approved', reject: 'rejected', revoke: 'revoked' }[action];
    await db.run(
      'UPDATE receiver_requests SET status=?,actor=?,decidedAt=? WHERE requestId=?',
      status,
      actor,
      Date.now(),
      requestId,
    );
    if (action === 'revoke') {
      // Fence pending challenges and pause deliveries until a new approval and proof.
      await db.run(
        `UPDATE destinations SET status='pending',challengeId=NULL,expires=NULL,lease=NULL,leaseUntil=NULL
 WHERE project=? AND destinationId=?`,
        row.project,
        row.destinationId,
      );
    }
    return { status };
  });
}
