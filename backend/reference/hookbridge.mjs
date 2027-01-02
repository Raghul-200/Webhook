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
// URL.hostname is canonical here. Mirror the worker's private literal policy
// without adding package dependencies to this copyable SDK.
function privateTestUrl(url) {
  return process.env.NODE_ENV !== 'production' && url.protocol === 'http:' &&
    /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|\[f[cd][0-9a-f]{2}:)/.test(url.hostname) &&
    (url.hostname.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname));
}

// Shared HTTP transport. Credentials remain private to this instance.
class Transport {
  #key; #base; #timeout; #retries;
  constructor({ apiKey, baseURL, timeoutMs = 10000, maxRetries = 3, allowLocalHttp = false, allowPrivateHttp = false }) {
    this.#key = required(apiKey, 'apiKey');
    const url = new URL(required(baseURL, 'baseURL'));
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    const testHttp = allowPrivateHttp === true && privateTestUrl(url);
    if (url.protocol !== 'https:' && !testHttp && !(allowLocalHttp && local && url.protocol === 'http:'))
      throw new TypeError('HTTPS required');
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
    if ((u.protocol !== 'https:' && !privateTestUrl(u)) || u.username || u.password || u.hash)
      throw new TypeError('Expected HTTPS or a private development HTTP destination');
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

