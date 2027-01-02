# HookBridge SDK — Backend implementation handover

**Contract version:** v1 reference | **Runtime:** Node.js 22/24, JavaScript ES modules

## 1. Status and instructions to the backend developer

This document includes the complete executable SDK reference extracted from the embedded `eventguard.mjs` in the supplied EventGuard_SDK_Source.pdf, renamed to HookBridge (including signature headers). The supplied Function Reference and Client Guide inform the API contract. The actual newer Codex-generated SDK was not supplied; compare it with this reference before freezing the contract. The source appendix is a renamed original, not an implementation of every enhancement in the later Codex prompt. Response examples and unspecified policy fields below are proposed conventions to agree on, not verified existing backend behaviour.

Build an independent Express.js backend compatible with the SDK. Do not put the backend inside the testing API gateway or SDK. Use the SDK directly by relative import; no npm packaging is required. Keep authentication, tenant isolation, persistence, routing, delivery, retries and monitoring on the backend. Do not change the SDK's public API without coordinating with its developer.

## 2. Public interface and endpoint inventory

All HTTP calls use `Authorization: Bearer <credential>` and `Accept: application/json`. JSON requests use `Content-Type: application/json`. The project prefix P below means `/v1/projects/{projectId}`. IDs in URL paths must match `[A-Za-z0-9_-]+`. Cursors are opaque strings. All successful responses must contain JSON except explicitly documented 204 responses. Return JSON directly, not a universal `{data: ...}` wrapper around receipts.

| # | SDK function | HTTP method and path | Input / backend responsibility |
|---|---|---|---|
| 1 | publish(event, data, options?) | POST /v1/events | Event envelope; Idempotency-Key header; durable acceptance |
| 2 | publishBatch(items) | POST /v1/events/batch | `{events:[...]}`; per-item keys and outcomes |
| 3 | getEventStatus(eventId) | GET /v1/events/{eventId} | Tenant-scoped event and routing status |
| 4 | getDeliveries(eventId, cursor?) | GET /v1/deliveries?eventId=...&cursor=... | Paginated deliveries |
| 5 | getDeliveryAttempts(deliveryId, cursor?) | GET /v1/deliveries/{deliveryId}/attempts?cursor=... | Paginated immutable attempt history |
| 6 | healthCheck() | GET /v1/health/live | API liveness only |
| 7 | registerEvent(config) | POST P/event-types | name, producerServiceId, schema |
| 8 | registerDestination(config) | POST P/destinations | serviceId, url, timeoutMs (default 5000) |
| 9 | verifyDestination(id) | POST P/destinations/{id}/verify | Empty JSON object; start ownership challenge |
| 10 | createSubscription(config) | POST P/subscriptions | eventTypeId, destinationId, optional filter and retryPolicy |
| 11 | replayDelivery(id, reason, key?) | POST /v1/deliveries/{id}/replay | `{reason}` and Idempotency-Key header |
| 12 | createWorkflow(config) | POST P/workflows | name, trigger, steps, dependencies |
| 13 | publishWorkflow(id) | POST P/workflows/{id}/publish | Empty JSON object; freeze version |
| 14 | listWorkflows(cursor?) | GET P/workflows?cursor=... | Paginated workflow definitions/versions |
| 15 | listInstances(filters?) | GET P/workflow-instances?correlationId=...&status=...&cursor=... | Filtered workflow instances |
| 16 | getInstance(id) | GET P/workflow-instances/{id} | Observed steps, deadlines and status |
| 17 | generateIdempotencyKey() | Local | UUID; backend enforces uniqueness atomically |
| 18 | verifySignature(input) | Local | HMAC and timestamp verification; backend must sign identically |
| 19 | verifyWebhook(input) | Local | Verify signature then parse envelope |
| 20 | createWebhookHandler(config) | Local | Express middleware; 204 only after successful callback |

Classes: `Webhook` (producer/read client), `WebhookAdmin` (management client), `WebhookError` (structured error). Constructors perform no network requests. Both clients share the private Transport implementation.

## 3. Authentication and configuration

Create users, projects, memberships, registered services and scoped credentials through backend administration facilities (not part of the 20 SDK functions). Resolve project and service from authenticated credentials; never trust a caller-supplied tenant identifier. Enforce project membership and ownership on every query, including nested IDs and replay. Use separate producer and management credentials; hash API keys at rest, encrypt signing secrets, support revocation and rotation. Suggested scopes: events:publish, events:read, deliveries:read, deliveries:replay and explicit project management permissions. Return 401 for invalid credentials, 403 for insufficient permissions, and consistently hide cross-tenant resources. Liveness may be public but must accept the SDK's bearer header.

## 4. Publication contract

POST /v1/events example:

```json
{"event":"payment.succeeded.v1","data":{"orderId":"ORD101"},"correlationId":"checkout-101","causationId":null}
```

Header `Idempotency-Key: payment-101-success`. `correlationId` may be omitted; `causationId` defaults to null. Event names match `^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$`. Data must be a JSON object. Enforce 256 KiB on the complete request, validate event catalog, producer permission and registered JSON schema. Reject malformed or oversized input before persistence.

Return HTTP 202 only after a transaction commits the event and durable routing/outbox record:

```json
{"eventId":"EVT001","status":"accepted"}
```

Use a unique constraint on project, operation and idempotency key (and credential/service namespace if agreed). Atomically associate the key with a request fingerprint and receipt. Same key + same logical payload returns the original receipt; different payload returns 409. Handle concurrent requests without check-then-insert races. Retain keys for the agreed retry/recovery horizon. Never acknowledge before durable commit. HTTP 202 means accepted, not delivered.

POST /v1/events/batch accepts 1–100 items, each containing event, data, idempotencyKey and optional correlationId/causationId. Reject duplicate keys within a batch. Enforce 256 KiB across the whole body. Each item must use the same publication idempotency semantics as single publication. Proposed HTTP 200 partial-result response:

```json
{"results":[{"idempotencyKey":"key1","status":"accepted","eventId":"EVT001"},{"idempotencyKey":"key2","status":"rejected","httpStatus":422,"error":{"code":"SCHEMA_INVALID","message":"Invalid payload"}}]}
```

Preserve item identity and return an outcome for each item. Retrying the whole batch after a lost response must not duplicate accepted events. The reference SDK returns results unchanged; the caller inspects each item.

## 5. Administration and monitoring responses

The following are proposed JSON response shapes; confirm with the actual SDK and frontend before freezing. All IDs are strings. Timestamps are ISO 8601 UTC strings. Use `null` for absent optional timestamps and `nextCursor:null` at the end of a list. Do not fabricate monitoring state.

| Operation | Success status | Example response |
|---|---|---|
| healthCheck | 200 | `{"status":"ok"}` |
| registerEvent | 201 | `{"eventTypeId":"TYPE001","name":"payment.succeeded.v1"}` |
| registerDestination | 201 | `{"destinationId":"DEST001","status":"pending"}` |
| verifyDestination | 202 | `{"destinationId":"DEST001","status":"pending","challenge":{...}}` |
| createSubscription | 201 | `{"subscriptionId":"SUB001","status":"active"}` |
| getEventStatus | 200 | `{"eventId":"EVT001","status":"accepted","routingStatus":"routed","createdAt":"..."}` |
| getDeliveries | 200 | `{"items":[{"deliveryId":"DEL001","eventId":"EVT001","destinationId":"DEST001","status":"retry_scheduled","attemptCount":1,"nextRetryAt":"..."}],"nextCursor":null}` |
| getDeliveryAttempts | 200 | `{"items":[{"attemptId":"ATT001","attemptNumber":1,"httpStatus":503,"durationMs":120,"outcome":"failed"}],"nextCursor":null}` |
| replayDelivery | 202 | `{"eventId":"EVT001","deliveryId":"DEL002","status":"queued"}` |
| createWorkflow | 201 | `{"workflowId":"WF001","status":"draft"}` |
| publishWorkflow | 200 | `{"workflowId":"WF001","versionId":"WV001","status":"published"}` |
| listWorkflows / listInstances | 200 | `{"items":[],"nextCursor":null}` |
| getInstance | 200 | `{"instanceId":"WI001","versionId":"WV001","correlationId":"checkout-101","status":"running","steps":[]}` |

Register event: validate name, producerServiceId and JSON Schema. Destination: require HTTPS, no credentials or fragment; enforce SSRF protections on verification and every delivery (including DNS rebinding, private/reserved addresses, redirects and egress controls). Ownership verification is a backend process; agree on DNS or HTTPS challenge details and a way for operators to read verification status. A 202 is not proof of ownership. Only verified destinations can receive deliveries. Subscription: ensure all referenced entities belong to the same project; validate filter and retryPolicy with a documented non-executable schema. Filter syntax and policy fields remain to be agreed. Management writes without keys are not automatically retried by the SDK; provide a way to reconcile uncertain outcomes.

## 6. Delivery, acknowledgements and signing

Route accepted events to matching subscriptions using durable jobs. Create one delivery per intended destination with a uniqueness constraint appropriate to the routing policy. Persist attempts and next retry time. A worker claims a delivery, records an attempt, serializes the outgoing envelope once, signs the exact bytes, sends POST and waits for the consumer response. Example body:

```json
{"eventId":"EVT001","event":"payment.succeeded.v1","data":{"orderId":"ORD101"},"correlationId":"checkout-101","causationId":null}
```

Backend signing example (Node.js):

```javascript
import { createHmac } from 'node:crypto';
const rawBody = Buffer.from(JSON.stringify(envelope), 'utf8');
const timestamp = String(Math.floor(Date.now() / 1000));
const signature = createHmac('sha256', secret)
  .update(`${timestamp}.${deliveryId}.`).update(rawBody).digest('hex');
const headers = {
  'Content-Type': 'application/json',
  'X-HookBridge-Timestamp': timestamp,
  'X-HookBridge-Delivery-Id': deliveryId,
  'X-HookBridge-Signature': signature
};
// Send rawBody unchanged with these headers using the SSRF-safe HTTP transport.
```

Signature is exactly 64 hex characters, no prefix. Secret is a UTF-8 string of at least 32 bytes; use high-entropy generated secrets. Receiver supports one or two secrets for rotation. Timestamp is Unix seconds, default tolerance 300 seconds (1–900 configurable). Delivery ID is 1–128 ASCII letters, digits, underscores or hyphens. Incoming raw body limit is 256 KiB. No compression or body reserialization. Use Node-style lowercase header keys in verifyWebhook. Consumer must mount express.raw before express.json and atomically deduplicate by event/business identity before committing. The SDK returns 204 on successful callback (including a committed duplicate), 401 on failed verification, 400 on malformed signed envelope and 503 on callback failure.

Treat 204 as the agreed consumer ACK. Missing ACK, timeout or retryable failure must schedule a durable retry according to policy. Do not create a separate ACK endpoint. Automatic retry preserves eventId and deliveryId, creates a new attemptId and signs with a fresh timestamp. Manual replay preserves eventId, creates a new deliveryId, records reason and uses a keyed atomic operation. Preserve original history. A timeout does not prove the consumer failed. At-least-once attempts and consumer idempotency are required; exactly-once HTTP delivery is not guaranteed.

Separate three timers: SDK ingestion request timeout, backend delivery ACK timeout/retry schedule, and signature freshness window. Timestamp validation alone does not prevent replay within the window. Persist retry schedules and recover expired worker claims after crashes; do not rely on in-memory setTimeout alone. Use bounded attempts, jitter, backpressure, concurrency limits and dead-letter state. Define retry policy explicitly (suggest 408/429/5xx transient, 400/401/403 permanent, subject to policy). Record each attempt's start/end, HTTP status, error category, ACK latency and next retry time. Prevent stale workers from overwriting newer state.

## 7. Workflow monitoring

Example createWorkflow body:

```json
{"name":"checkout","trigger":"payment.succeeded.v1","steps":[{"key":"paid","event":"payment.succeeded.v1","producer":"Payment","deadlineMs":0},{"key":"confirmed","event":"order.confirmed.v1","producer":"Order","deadlineMs":30000}],"dependencies":[["paid","confirmed"]]}
```

Validate unique keys, registered events and producers, nonnegative deadlines, dependency references and acyclic graph. Agree on producer identifier mapping, deadline anchor, correlation uniqueness, late/out-of-order events and missing correlation handling. Freeze published versions; observe accepted business events using correlationId and causationId, not delivery ACKs. Persist observations idempotently, monitor deadlines durably and expose actual instance status. The SDK does not execute workflows.

## 8. Transport and errors

Reference defaults: timeout 10 seconds per attempt (1–60000 ms), 3 additional retries (0–5), HTTPS required except explicitly enabled loopback HTTP. GET, keyed single publish/replay and per-item keyed batch can retry network errors and HTTP 408, 429, 500, 502, 503, 504. Other admin writes are sent once. Retry delays use full jitter up to min(10000, 500 * 2^attempt) ms; honor Retry-After seconds or HTTP date, stop automatic retries if above 60 seconds. Return 400 invalid request, 401 invalid credential, 403 insufficient scope, 404 missing resource, 409 conflict, 413 too large, 422 schema rejection, 429 rate limit and 503 temporary unavailability as appropriate. Suggested error body `{ "error": {"code":"...","message":"..."} }`; the reference SDK does not parse non-2xx error bodies. Do not include secrets in errors.

## 9. Compatibility gaps to resolve before production

The source appendix is the original preview with naming changes only. It accepts any 2xx JSON (or 204 null), rather than strictly validating ACK/status/receipt schemas. It lacks the later prompt's caller cancellation, bounded response reading, structured outcomeUnknown/code/attempts fields, strict JSON serializability checks, comprehensive workflow validation and startup secret validation. It does not fully validate envelope metadata or normalize arbitrary header casing. Redirect failures may be retried as network errors for safe operations. Do not assume these enhancements exist. Backend must validate independently; SDK developer should reconcile and test the newer implementation. No backend source was inspected. The exact filter grammar, retry policy schema, ownership challenge, workflow semantics, response schemas and authorization scopes require joint confirmation.

## 10. Integration acceptance tests

- Run actual SDK calls against the real backend for all 16 HTTP methods; check exact paths, bodies, auth, status and JSON shape.
- Test single and batch lost ACK after commit, concurrent same-key submissions, changed payload conflict and tenant isolation.
- Test worker crash after send and before recording ACK, Redis/queue outage if used, durable recovery, retry exhaustion and manual replay.
- Test valid signature, changed bytes/ID/timestamp, stale/future timestamp, secret rotation, duplicate delivery within freshness window and callback failure.
- Verify 204 is sent only after durable consumer processing; duplicate event does not repeat business side effects.
- Test destination verification, SSRF, revoked keys, cross-project references, pagination and workflow deadlines/out-of-order observations.
- Record real test commands/results and unresolved issues. Mock success is not proof of backend integration.

## 11. Complete SDK implementation (reference source)

The following is the full contents of the accompanying `hookbridge.mjs`, including every public function and private helper. Import it directly; do not package or publish it.

```javascript
import { randomUUID, createHmac, timingSafeEqual } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

// A structured error lets callers distinguish HTTP failures from network failures.
export class WebhookError extends Error {
  constructor(message, { status = 0, cause, retryable = false } = {}) {
    super(message, { cause });
    this.name = 'WebhookError';
    this.status = status;
    this.retryable = retryable;
  }
}

// Validate inputs before sending them over the network.
function required(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${name} is required`);
  return value;
}
function eventBody(event, data) {
  required(event, 'event');
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(event)) throw new TypeError('Invalid event name');
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new TypeError('data must be an object');
  return { event, data };
}
export const generateIdempotencyKey = () => randomUUID();
function segment(id) {
  required(id, 'id');
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new TypeError('Invalid ID');
  return id;
}
function envelope(event, data, { correlationId, causationId = null }) {
  if (correlationId !== undefined) required(correlationId, 'correlationId');
  if (causationId !== null) required(causationId, 'causationId');
  return { ...eventBody(event, data), correlationId, causationId };
}
function query(fields) {
  const q = new URLSearchParams();
  for (const [k,v] of Object.entries(fields)) {
    if (v != null) q.set(k, required(v, k));
  }
  return q.size ? '?' + q : '';
}
// Shared HTTP transport. Credentials remain private to this instance.
class Transport {
  #key; #base; #timeout; #retries;
  constructor({ apiKey, baseURL, timeoutMs = 10000, maxRetries = 3, allowLocalHttp = false }) {
    this.#key = required(apiKey, 'apiKey');
    const url = new URL(required(baseURL, 'baseURL'));
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(allowLocalHttp && local && url.protocol === 'http:')) throw new TypeError('HTTPS required');
    if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new TypeError('baseURL must be an origin');
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) throw new TypeError('Invalid timeout');
    if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 5) throw new TypeError('Invalid retry count');
    this.#base = url.origin; this.#timeout = timeoutMs; this.#retries = maxRetries;
  }
  async request(method, path, { body, key, batch = false } = {}) {
    // Serialize once: every retry must send exactly the same payload and key.
    const raw = body === undefined ? undefined : JSON.stringify(body);
    if (raw && Buffer.byteLength(raw) > 256 * 1024) throw new TypeError('Payload exceeds 256 KiB');
    const headers = { Authorization: `Bearer ${this.#key}`, Accept: 'application/json' };
    if (raw !== undefined) headers['Content-Type'] = 'application/json';
    if (key !== undefined) headers['Idempotency-Key'] = required(key, 'idempotencyKey');
    const safeRetry = method === 'GET' || Boolean(key) || batch;
    for (let attempt = 0; ; attempt++) {
      let failure, retryAfter = 0;
      try {
        // Never follow redirects with credentials. Timeout covers reading the body too.
        const response = await fetch(this.#base + path, { method, headers, body: raw,
          redirect: 'error', signal: AbortSignal.timeout(this.#timeout) });
        if (response.ok) {
          if (response.status === 204) return null;
          try { return await response.json(); }
          catch (cause) { throw new WebhookError('Invalid API response; outcome may be unknown', { cause }); }
        }
        const hint = response.headers.get('retry-after');
        if (hint) retryAfter = /^\d+$/.test(hint) ? Number(hint) * 1000 : Math.max(0, Date.parse(hint) - Date.now()) || 0;
        await response.body?.cancel();
        failure = new WebhookError(`HookBridge returned HTTP ${response.status}`, { status: response.status,
          retryable: [408, 429, 500, 502, 503, 504].includes(response.status) });
      } catch (cause) {
        failure = cause instanceof WebhookError ? cause : new WebhookError('Network request failed; outcome may be unknown', { cause, retryable: true });
      }
      if (!safeRetry || !failure.retryable || attempt >= this.#retries || retryAfter > 60000) throw failure;
      // Exponential backoff plus jitter avoids synchronized retry storms.
      await sleep(Math.max(retryAfter, Math.random() * Math.min(10000, 500 * 2 ** attempt)));
    }
  }
}


// Producer and read operations
export class Webhook {
  #http;
  constructor(config) { this.#http = new Transport(config); }

  publish(event, data, options = {}) {
    const key = options.idempotencyKey ?? generateIdempotencyKey();
    const body = envelope(event, data, options);
    return this.#http.request('POST', '/v1/events', { body, key });
  }

  publishBatch(items) {
    if (!Array.isArray(items) || !items.length || items.length > 100)
      throw new TypeError('Expected 1 to 100 events');
    const seen = new Set();
    const events = Array.from(items, item => {
      const idempotencyKey = required(item.idempotencyKey, 'item key');
      if (seen.has(idempotencyKey)) throw new TypeError('Repeated key');
      seen.add(idempotencyKey);
      return { ...envelope(item.event, item.data, item), idempotencyKey };
    });
    return this.#http.request('POST', '/v1/events/batch', {
      body: { events }, batch: true
    });
  }

  getEventStatus(id) {
    return this.#http.request('GET', '/v1/events/' + segment(id));
  }
  getDeliveries(eventId, cursor) {
    const q = query({ eventId: segment(eventId), cursor });
    return this.#http.request('GET', '/v1/deliveries' + q);
  }
  getDeliveryAttempts(id, cursor) {
    const path = '/v1/deliveries/' + segment(id) + '/attempts';
    return this.#http.request('GET', path + query({ cursor }));
  }
  healthCheck() {
    return this.#http.request('GET', '/v1/health/live');
  }
}

// Use a separate, authorized management token.
export class WebhookAdmin {
  #http;
  #root;
  constructor(config) {
    this.#http = new Transport(config);
    this.#root = '/v1/projects/' + segment(config.projectId);
  }
  #post(path, body) {
    return this.#http.request('POST', this.#root + path, { body });
  }
  registerEvent({ name, producerServiceId, schema }) {
    required(name, 'name');
    segment(producerServiceId);
    if (!schema || typeof schema !== 'object' || Array.isArray(schema))
      throw new TypeError('Expected schema object');
    return this.#post('/event-types', { name, producerServiceId, schema });
  }
  registerDestination({ serviceId, url, timeoutMs = 5000 }) {
    segment(serviceId);
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.username || u.password || u.hash)
      throw new TypeError('Expected HTTPS destination');
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1)
      throw new TypeError('Invalid timeout');
    return this.#post('/destinations', { serviceId, url, timeoutMs });
  }
  verifyDestination(id) {
    return this.#post('/destinations/' + segment(id) + '/verify', {});
  }
  createSubscription({ eventTypeId, destinationId, filter, retryPolicy }) {
    segment(eventTypeId);
    segment(destinationId);
    return this.#post('/subscriptions', {
      eventTypeId, destinationId, filter, retryPolicy
    });
  }
  replayDelivery(id, reason, key = generateIdempotencyKey()) {
    const path = '/v1/deliveries/' + segment(id) + '/replay';
    return this.#http.request('POST', path, {
      body: { reason: required(reason, 'reason') }, key
    });
  }
  createWorkflow({ name, trigger, steps, dependencies }) {
    required(name, 'name');
    required(trigger, 'trigger');
    if (!Array.isArray(steps) || !steps.length)
      throw new TypeError('Expected workflow steps');
    return this.#post('/workflows', { name, trigger, steps, dependencies });
  }
  publishWorkflow(id) {
    return this.#post('/workflows/' + segment(id) + '/publish', {});
  }
  listWorkflows(cursor) {
    const path = this.#root + '/workflows' + query({ cursor });
    return this.#http.request('GET', path);
  }
  listInstances({ correlationId, status, cursor } = {}) {
    const path = this.#root + '/workflow-instances';
    const q = query({ correlationId, status, cursor });
    return this.#http.request('GET', path + q);
  }
  getInstance(id) {
    const path = this.#root + '/workflow-instances/' + segment(id);
    return this.#http.request('GET', path);
  }
}
// Consumer security: sign timestamp.deliveryId.rawBody using HMAC-SHA256.
// Never parse or reserialize JSON before checking its signature.
export function verifySignature({ rawBody, timestamp, deliveryId, signature, secrets, toleranceSeconds = 300 }) {
  if (!Buffer.isBuffer(rawBody) || rawBody.length > 256 * 1024) return false;
  if (typeof timestamp !== 'string' || !/^\d{1,12}$/.test(timestamp)) return false;
  if (typeof deliveryId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(deliveryId)) return false;
  if (typeof signature !== 'string' || !/^[a-fA-F0-9]{64}$/.test(signature)) return false;
  if (!Number.isInteger(toleranceSeconds) || toleranceSeconds < 1 || toleranceSeconds > 900) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > toleranceSeconds) return false;
  const keys = Array.isArray(secrets) ? secrets : [secrets]; // current and previous secret during rotation
  if (!keys.length || keys.length > 2 || keys.some(k => typeof k !== 'string' || Buffer.byteLength(k) < 32)) return false;
  const received = Buffer.from(signature, 'hex');
  let valid = false;
  for (const secret of keys) {
    const expected = createHmac('sha256', secret).update(`${timestamp}.${deliveryId}.`).update(rawBody).digest();
    valid = timingSafeEqual(expected, received) || valid;
  }
  return valid;
}

export function verifyWebhook({ rawBody, headers = {}, secrets, toleranceSeconds }) {
  const deliveryId = headers['x-hookbridge-delivery-id'];
  if (!verifySignature({ rawBody, deliveryId, timestamp: headers['x-hookbridge-timestamp'], signature: headers['x-hookbridge-signature'], secrets, toleranceSeconds })) {
    throw new WebhookError('Invalid or expired webhook signature', { status: 401 });
  }
  let payload;
  try { payload = JSON.parse(rawBody.toString('utf8')); eventBody(payload.event, payload.data); required(payload.eventId, 'eventId'); }
  catch (cause) { throw new WebhookError('Invalid webhook payload', { status: 400, cause }); }
  return { deliveryId, ...{ payload } };
}

// Express adapter. Mount with express.raw() BEFORE any JSON parser.
// processOnce MUST atomically deduplicate and commit business changes in the customer's DB.
// It must return only after commit, including when a duplicate was already committed.
export function createWebhookHandler({ secrets, processOnce, toleranceSeconds = 300 }) {
  if (typeof processOnce !== 'function') throw new TypeError('A durable processOnce callback is required');
  return async (req, res) => {
    let verified;
    try { verified = verifyWebhook({ rawBody: req.body, headers: req.headers, secrets, toleranceSeconds }); }
    catch (error) { return res.status(error.status === 400 ? 400 : 401).json({ error: 'Webhook rejected' }); }
    try {
      await processOnce(verified);
      return res.status(204).end();
    } catch {
      // No success acknowledgement on failed business processing; HookBridge can retry.
      return res.status(503).json({ error: 'Processing temporarily unavailable' });
    }
  };
}

```
