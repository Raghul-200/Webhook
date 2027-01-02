import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { id } from './common.js';
import { approved } from './approvals.js';
import { transport } from './egress.js';
import { deadlines } from './workflows.js';

export function signedHeaders(secret, deliveryId, rawBody, ms) {
  const stamp = String(Math.floor(ms / 1000));
  const signature = createHmac('sha256', secret)
    .update(`${stamp}.${deliveryId}.`)
    .update(rawBody)
    .digest('hex');
  return {
    'Content-Type': 'application/json',
    'X-HookBridge-Timestamp': stamp,
    'X-HookBridge-Delivery-Id': deliveryId,
    'X-HookBridge-Signature': signature,
  };
}

function retryDelay(hint, now) {
  if (!hint) return 0;
  const ms = /^\d+$/.test(hint) ? Number(hint) * 1000 : Date.parse(hint) - now;
  return Math.max(0, ms || 0);
}

async function finalize(db, job, result, now, random) {
  const { project, deliveryId, attemptCount, lease } = job;
  const { status = null, retryAfter, error = null } = result;
  const acknowledged = status === 204;
  const transient =
    !['blocked', 'configuration'].includes(error) &&
    (status == null ||
      status === 408 ||
      status === 429 ||
      status >= 500 ||
      (status >= 200 && status < 300));
  const policy = JSON.parse(job.policy);
  const minimum = retryDelay(retryAfter, now);
  const retired =
    !acknowledged &&
    await db.one(
      "SELECT 1 FROM destinations WHERE project=? AND destinationId=? AND status='retired'",
      project,
      job.destinationId,
    );
  const retry =
    !retired &&
    !acknowledged &&
    transient &&
    attemptCount < policy.maxAttempts &&
    minimum <= 86400000;
  const jitter = Math.floor(
    random() * Math.min(policy.capMs, policy.baseMs * 2 ** (attemptCount - 1)),
  );
  const due = retry ? now + Math.max(minimum, jitter, 1) : null;
  const state = retired
    ? 'cancelled'
    : acknowledged
      ? 'delivered'
      : retry
        ? 'retry_scheduled'
        : 'dead_letter';
  const category = acknowledged ? null : (error ?? (status < 300 ? 'missing_ack' : 'http_failure'));
  const updated = await db.run(
    `UPDATE deliveries SET status=?,due=?,lease=NULL,leaseUntil=NULL
    WHERE project=? AND deliveryId=? AND status='in_flight' AND lease=?`,
    state,
    due,
    project,
    deliveryId,
    lease,
  );
  if (!updated.changes) return false;
  await db.run(
    `UPDATE attempts SET endedAt=?,httpStatus=?,outcome=?,errorCategory=?,nextRetryAt=?
    WHERE project=? AND deliveryId=? AND attemptId=? AND endedAt IS NULL`,
    now,
    status,
    acknowledged ? 'acknowledged' : 'failed',
    category,
    due,
    project,
    deliveryId,
    lease,
  );
  return true;
}

export function worker(
  db,
  keys,
  {
    send = transport(undefined, undefined, undefined, (target) => approved(db, target)),
    now = Date.now,
    random = Math.random,
  } = {},
) {
  async function recover() {
    await db.tx(async () => {
      const time = now();
      await deadlines(db, time);
      for (const row of await db.all(
        `SELECT * FROM deliveries WHERE status='in_flight' AND leaseUntil<=?
        ORDER BY leaseUntil LIMIT 100`,
        time,
      ))
        await finalize(db, row, { error: 'lease_expired' }, time, random);
      await db.run(
        `UPDATE destinations SET status='failed',challengeId=NULL,expires=NULL,lease=NULL,leaseUntil=NULL
        WHERE challengeId IS NOT NULL AND expires<=?`,
        time,
      );
    });
  }
  function claim() {
    return db.tx(async () => {
      const time = now();
      const row = await db.one(
        `SELECT d.*,t.url,t.timeoutMs,t.currentKey,e.rawBody FROM deliveries d
        JOIN events e USING(project,eventId) JOIN destinations t USING(project,destinationId)
        WHERE d.status IN ('queued','retry_scheduled') AND d.due<=? AND t.status='verified'
        ORDER BY d.due,d.seq LIMIT 1 FOR UPDATE OF d SKIP LOCKED`,
        time,
      );
      if (!row) return;
      row.lease = id();
      row.attemptCount++;
      row.leaseUntil = time + row.timeoutMs + 15000;
      await db.run(
        `UPDATE deliveries SET status='in_flight',lease=?,leaseUntil=?,due=NULL,attemptCount=?
        WHERE project=? AND deliveryId=?`,
        row.lease,
        row.leaseUntil,
        row.attemptCount,
        row.project,
        row.deliveryId,
      );
      await db.run(
        'INSERT INTO attempts(project,deliveryId,attemptId,attemptNumber,startedAt) VALUES(?,?,?,?,?)',
        row.project,
        row.deliveryId,
        row.lease,
        row.attemptCount,
        time,
      );
      return row;
    });
  }
  async function dispatch(job) {
    console.info(
      `[webhook] request project=${job.project} deliveryId=${job.deliveryId} destinationId=${job.destinationId} url=${job.url} attempt=${job.attemptCount} bytes=${job.rawBody.length}`,
    );
    try {
      const raw = Buffer.from(job.rawBody);
      const headers = signedHeaders(keys.read(job), job.deliveryId, raw, now());
      const result = await send(
        {
          project: job.project,
          destinationId: job.destinationId,
          url: job.url,
          timeoutMs: job.timeoutMs,
        },
        raw,
        headers,
      );
      console.info(
        `[webhook] response project=${job.project} deliveryId=${job.deliveryId} status=${result.status ?? 'none'} outcome=${result.status === 204 ? 'acknowledged' : 'failed'}`,
      );
      return result;
    } catch (err) {
      let error;
      if (err.code === 'ERR_OSSL_BAD_DECRYPT' || /authenticate data/.test(err.message))
        error = 'configuration';
      else if (err.error?.code === 'EGRESS_DENIED')
        error = 'blocked';
      else
        error =
          ['ABORT_ERR', 'ETIMEDOUT'].includes(err.code) || err.name === 'TimeoutError'
            ? 'timeout'
            : 'network';
      console.info(
        `[webhook] response project=${job.project} deliveryId=${job.deliveryId} status=none outcome=failed error=${error}`,
      );
      return { error };
    }
  }
  function finish(job, result) {
    return db.tx(async () => {
      const time = now();
      if (time >= job.leaseUntil) return false;
      return await finalize(db, job, result, time, random);
    });
  }
  async function verify() {
    const dest = await db.tx(async () => {
      const time = now();
      const row = await db.one(
        `SELECT * FROM destinations WHERE challengeId IS NOT NULL AND expires>?
        AND (leaseUntil IS NULL OR leaseUntil<=?) ORDER BY expires LIMIT 1 FOR UPDATE SKIP LOCKED`,
        time,
        time,
      );
      if (!row) return;
      row.lease = id();
      await db.run(
        'UPDATE destinations SET lease=?,leaseUntil=? WHERE project=? AND destinationId=?',
        row.lease,
        time + row.timeoutMs + 15000,
        row.project,
        row.destinationId,
      );
      return row;
    });
    if (!dest) return false;
    let verified = false;
    try {
      const nonce = randomBytes(32).toString('base64url');
      const { destinationId, challengeId } = dest;
      const payload = Buffer.from(
        JSON.stringify({ type: 'hookbridge.challenge', destinationId, challengeId, nonce }),
      );
      const expected = createHmac('sha256', keys.read(dest))
        .update('verify.' + challengeId + '.' + nonce)
        .digest();
      const { status, proof } = await send(
        { project: dest.project, destinationId, url: dest.url, timeoutMs: dest.timeoutMs },
        payload,
      );
      verified =
        status === 200 &&
        typeof proof === 'string' &&
        /^[a-f0-9]{64}$/i.test(proof) &&
        timingSafeEqual(expected, Buffer.from(proof, 'hex'));
      console.info(
        `[receiver] challenge project=${dest.project} destinationId=${destinationId} url=${dest.url} status=${status} result=${verified ? 'verified' : 'failed'}`,
      );
    } catch {
      /* A failed challenge grants no ownership. */
      console.info(
        `[receiver] challenge project=${dest.project} destinationId=${dest.destinationId} url=${dest.url} status=none result=failed`,
      );
    }
    const time = now();
    await db.run(
      `UPDATE destinations SET status=?,challengeId=NULL,expires=NULL,lease=NULL,leaseUntil=NULL
      WHERE project=? AND destinationId=? AND challengeId=? AND lease=? AND leaseUntil>? AND expires>?`,
      verified ? 'verified' : 'failed',
      dest.project,
      dest.destinationId,
      dest.challengeId,
      dest.lease,
      time,
      time,
    );
    return true;
  }

  async function deliver() {
    const job = await claim();
    if (!job) return false;
    await finish(job, await dispatch(job));
    return true;
  }
  return { recover, claim, dispatch, finish, verify, deliver };
}
