import {
  canonical,
  check,
  conflict,
  digest,
  fields,
  found,
  id,
  limit,
  object,
  Problem,
  segment,
  string,
} from './common.js';
import { eventName, validator } from './catalog.js';
import { observe } from './workflows.js';

function keyValid(key) {
  return typeof key === 'string' && /^[\x21-\x7e]{1,256}$/.test(key);
}

// Caller holds BEGIN IMMEDIATE across lookup, mutation and receipt insertion.
async function keyed(db, auth, op, key, payload, mutate) {
  check(keyValid(key));
  const args = [auth.project, op, auth.serviceId ?? '', key];
  await db.run(
    'SELECT pg_advisory_xact_lock(hashtextextended(?, 0))',
    JSON.stringify(args),
  );
  const hash = digest(canonical(payload));
  const prior = await db.one(
    'SELECT * FROM receipts WHERE project=? AND operation=? AND namespace=? AND idem=?',
    ...args,
  );
  if (prior) {
    check(
      prior.fingerprint === hash,
      409,
      'IDEMPOTENCY_CONFLICT',
      'Key already used with a different request',
    );
    return JSON.parse(prior.receipt);
  }
  const receipt = await mutate();
  await db.run('INSERT INTO receipts VALUES(?,?,?,?,?,?)', ...args, hash, JSON.stringify(receipt));
  return receipt;
}
export async function publish(db, auth, body, key, now) {
  const { project, serviceId } = auth;
  check(fields(body, ['event', 'data', 'correlationId', 'causationId']));
  const { event, data, correlationId, causationId = null } = body;
  check(
    eventName(event) &&
      object(data) &&
      (correlationId === undefined || string(correlationId)) &&
      (causationId === null || string(causationId)),
  );
  const payload = { event, data, causationId };
  if (correlationId !== undefined) payload.correlationId = correlationId;
  return await keyed(db, auth, 'publish', key, payload, async () => {
    const type = found(await db.one('SELECT * FROM types WHERE project=? AND name=?', project, event));
    check(type.producerServiceId === serviceId, 403, 'FORBIDDEN', 'Producer not authorized');
    check(validator(type.schema)(data), 422, 'SCHEMA_INVALID', 'Invalid payload');
    const eventId = id();
    const envelope = { eventId, ...payload };
    const bytes = Buffer.from(JSON.stringify(envelope));
    check(bytes.length <= limit, 413, 'TOO_LARGE', 'Delivery envelope exceeds 256 KiB');
    await db.run(
      'INSERT INTO events VALUES(?,?,?,?,?,?,?)',
      project,
      eventId,
      type.eventTypeId,
      correlationId ?? null,
      causationId,
      bytes,
      now,
    );
    const matches = await db.all(
      `SELECT destinationId,filter,policy FROM subscriptions
      JOIN destinations USING(project,destinationId) WHERE project=? AND eventTypeId=? AND status='verified'`,
      project,
      type.eventTypeId,
    );
    let deliveries = 0;
    for (const sub of matches) {
      if (
        Object.entries(JSON.parse(sub.filter)).every(([k, v]) => Object.hasOwn(data, k) && data[k] === v)
      ) {
        await db.run(
          'INSERT INTO deliveries(project,deliveryId,eventId,destinationId,due,policy) VALUES(?,?,?,?,?,?)',
          project,
          id(),
          eventId,
          sub.destinationId,
          now,
          sub.policy,
        );
        deliveries++;
      }
    }
    await observe(db, project, envelope, now);
    console.info(
      `[event] accepted project=${project} event=${event} eventId=${eventId} deliveries=${deliveries}`,
    );
    return { eventId, status: 'accepted' };
  });
}

export async function batch(db, auth, body, now) {
  const { events } = body;
  check(
    fields(body, ['events']) &&
      Array.isArray(events) &&
      events.length > 0 &&
      events.length <= 100 &&
      events.every((item) => object(item) && keyValid(item.idempotencyKey)) &&
      new Set(events.map((i) => i.idempotencyKey)).size === events.length,
  );
  const results = [];
  for (const { idempotencyKey, ...item } of events) {
    await db.run('SAVEPOINT item');
    try {
      results.push({ idempotencyKey, ...(await publish(db, auth, item, idempotencyKey, now)) });
    } catch (e) {
      if (!(e instanceof Problem)) throw e;
      await db.run('ROLLBACK TO item');
      results.push({ idempotencyKey, status: 'rejected', httpStatus: e.status, error: e.error });
    } finally {
      await db.run('RELEASE item');
    }
  }
  return { results };
}

export async function replay(db, auth, original, body, key, now) {
  check(segment(original) && fields(body, ['reason']) && string(body.reason, 1024));
  const { project, keyId } = auth;
  const source = found(
    await db.one(
      `SELECT d.*,t.status AS verified FROM deliveries d
    JOIN destinations t USING(project,destinationId) WHERE project=? AND deliveryId=?`,
      project,
      original,
    ),
  );
  return await keyed(db, auth, 'replay', key, { original, reason: body.reason }, async () => {
    conflict(source.verified === 'verified');
    const deliveryId = id();
    await db.run(
      `INSERT INTO deliveries(project,deliveryId,eventId,destinationId,due,policy,replayOf,reason,actor)
      VALUES(?,?,?,?,?,?,?,?,?)`,
      project,
      deliveryId,
      source.eventId,
      source.destinationId,
      now,
      source.policy,
      original,
      body.reason,
      keyId,
    );
    return { eventId: source.eventId, deliveryId, status: 'queued' };
  });
}
