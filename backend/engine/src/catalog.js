import Ajv from 'ajv';
import {
  canonical,
  check,
  conflict,
  fields,
  found,
  id,
  integer,
  object,
  segment,
  string,
} from './common.js';
import { destinationURL } from './egress.js';

// Restrict user schemas to bounded, local, non-regex validation.
const keywords = [
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'const',
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'minItems',
  'maxItems',
  'minProperties',
  'maxProperties',
  'description',
  'title',
  '$schema',
];
function inspect(schema, depth = 0) {
  check(depth <= 12 && fields(schema, keywords));
  if (schema.properties !== undefined) {
    check(object(schema.properties));
    for (const [key, value] of Object.entries(schema.properties)) {
      check(key !== '__proto__');
      inspect(value, depth + 1);
    }
  }
  if (schema.items !== undefined) inspect(schema.items, depth + 1);
  if (schema.additionalProperties !== undefined) check(typeof schema.additionalProperties === 'boolean');
  if (schema.enum !== undefined) check(Array.isArray(schema.enum) && schema.enum.length <= 100);
}
const validators = new Map();
export function validator(json) {
  if (!validators.has(json)) {
    try {
      const schema = JSON.parse(json);
      check(json.length <= 16384);
      inspect(schema);
      const validate = new Ajv({
        strict: true,
        strictTypes: false,
        strictRequired: false,
        ownProperties: true,
        allowUnionTypes: true,
        addUsedSchema: false,
      }).compile(schema);
      if (validators.size >= 64) validators.delete(validators.keys().next().value);
      validators.set(json, validate);
    } catch {
      check(false, 400, 'INVALID_SCHEMA', 'Invalid or unsupported JSON Schema');
    }
  }
  return validators.get(json);
}
async function service(db, p, s) {
  check(segment(s));
  found(await db.one('SELECT 1 FROM services WHERE project=? AND serviceId=?', p, s));
}
export const eventName = (name) =>
  typeof name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(name);

export async function register(db, p, b) {
  const { name, producerServiceId, schema } = b;
  check(fields(b, ['name', 'producerServiceId', 'schema']) && eventName(name) && object(schema));
  await service(db, p, producerServiceId);
  const json = canonical(schema);
  validator(json);
  const eventTypeId = id();
  conflict(
    (await db.run(
      'INSERT OR IGNORE INTO types VALUES(?,?,?,?,?)',
      p,
      eventTypeId,
      name,
      producerServiceId,
      json,
    )).changes,
  );
  return { eventTypeId, name };
}
export async function destination(db, p, b) {
  const { serviceId, url, timeoutMs = 5000 } = b;
  check(fields(b, ['serviceId', 'url', 'timeoutMs']) && integer(timeoutMs, 1, 30000));
  await service(db, p, serviceId);
  const destinationId = id();
  conflict(
    (await db.run(
      'INSERT OR IGNORE INTO destinations(project,destinationId,serviceId,url,timeoutMs) VALUES(?,?,?,?,?)',
      p,
      destinationId,
      serviceId,
      destinationURL(url).href,
      timeoutMs,
    )).changes,
  );
  return { destinationId, status: 'pending' };
}
export async function challenge(db, p, destinationId, now) {
  const dest = found(
    await db.one('SELECT * FROM destinations WHERE project=? AND destinationId=?', p, destinationId),
  );
  conflict(dest.currentKey && dest.status !== 'verified');
  const challengeId = dest.challengeId ?? id();
  if (!dest.challengeId)
    await db.run(
      `UPDATE destinations SET challengeId=?,expires=?,status='pending'
    WHERE project=? AND destinationId=?`,
      challengeId,
      now + 300000,
      p,
      destinationId,
    );
  const method = dest.url.startsWith('http:') ? 'http-hmac-sha256' : 'https-hmac-sha256';
  return { destinationId, status: 'pending', challenge: { challengeId, method } };
}
export async function subscribe(db, p, b) {
  const { eventTypeId, destinationId, filter = {}, retryPolicy = {} } = b;
  check(
    fields(b, ['eventTypeId', 'destinationId', 'filter', 'retryPolicy']) &&
      segment(eventTypeId) &&
      segment(destinationId),
  );
  found(await db.one('SELECT 1 FROM types WHERE project=? AND eventTypeId=?', p, eventTypeId));
  const dest = found(
    await db.one('SELECT status FROM destinations WHERE project=? AND destinationId=?', p, destinationId),
  );
  conflict(dest.status === 'verified');
  check(
    object(filter) &&
      Object.keys(filter).length <= 32 &&
      Object.entries(filter).every(
        ([k, v]) => string(k, 128) && (v === null || ['string', 'number', 'boolean'].includes(typeof v)),
      ),
  );
  check(fields(retryPolicy, ['maxAttempts', 'baseMs', 'capMs']));
  const policy = { maxAttempts: 5, baseMs: 1000, capMs: 60000, ...retryPolicy };
  check(
    integer(policy.maxAttempts, 1, 20) &&
      integer(policy.baseMs, 100, 60000) &&
      integer(policy.capMs, policy.baseMs, 3600000),
  );
  const subscriptionId = id();
  conflict(
    (await db.run(
      'INSERT OR IGNORE INTO subscriptions VALUES(?,?,?,?,?,?)',
      p,
      subscriptionId,
      eventTypeId,
      destinationId,
      canonical(filter),
      JSON.stringify(policy),
    )).changes,
  );
  return { subscriptionId, status: 'active' };
}
