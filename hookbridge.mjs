/** HookBridge SDK for Node.js 22 and 24. */
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

// ---- Public error and data types -------------------------------------------

/**
 * @typedef {{baseURL:string, apiKey:string, timeoutMs?:number, maxRetries?:number, allowLocalHttp?:boolean}} ClientConfig
 * @typedef {{correlationId?:string|null, causationId?:string|null}} Metadata
 * @typedef {Metadata & {idempotencyKey?:string, signal?:AbortSignal}} PublishOptions
 * @typedef {Metadata & {event:string, data:object}} Event
 * @typedef {Event & {idempotencyKey:string}} BatchItem
 * @typedef {{eventId:string, status:'accepted'}} Receipt
 * @typedef {{idempotencyKey:string} & (Receipt | {status:'rejected',code:string,retryable:boolean})} Result
 * @typedef {{items:object[], nextCursor?:string|null}} Page
 * @typedef {{secrets:string|string[], toleranceSeconds?:number}} SigningConfig
 * @typedef {{payload:Event & {eventId:string}, deliveryId:string}} Verified
 * @typedef {{key:string,event:string,producer:string,deadlineMs:number}} Step
 */

/** A redacted HookBridge protocol, verification or transport failure. */
export class WebhookError extends Error {
  /**
   * @param {string} message Safe diagnostic
   * @param {{status?:number,code?:string,retryable?:boolean,attempts?:number,outcomeUnknown?:boolean,cause?:Error}} [details]
   */
  constructor(message, { status = 0, code = 'HTTP_ERROR', retryable = false,
    attempts = 0, outcomeUnknown = false, cause } = {}) {
    super(message, { cause });
    this.name = 'WebhookError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    this.attempts = attempts;
    this.outcomeUnknown = outcomeUnknown;
  }
}

// ---- Local validation and JSON encoding ------------------------------------

const BODY_LIMIT = 256 * 1024;
const RESPONSE_LIMIT = 1024 * 1024;
const isRecord = value => value !== null && typeof value === 'object' &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const isText = value => typeof value === 'string' && value.trim().length > 0;
const isId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(value);
const isCursor = value => isText(value) && value.length <= 2048 &&
  value.isWellFormed() && !/[\x00-\x1f\x7f]/.test(value);

function check(condition, field) {
  if (!condition) throw new TypeError(`Invalid HookBridge ${field}`);
}

function record(value, field, allowed) {
  check(isRecord(value), field);
  if (allowed) {
    check(Reflect.ownKeys(value).every(k => allowed.includes(k) &&
      Object.hasOwn(Object.getOwnPropertyDescriptor(value, k), 'value')), field);
  }
}

function integer(value, min, max, field) {
  check(Number.isSafeInteger(value) && value >= min && value <= max, field);
}

function id(value) {
  check(isId(value), 'identifier');
  return value;
}

function key(value) {
  check(typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,254}$/.test(value), 'idempotency key');
  return value;
}

function eventName(value) {
  check(typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(value), 'event name');
}

function validateEvent({ event, data, correlationId, causationId }) {
  eventName(event);
  record(data, 'event data');
  if (correlationId != null) id(correlationId);
  if (causationId != null) id(causationId);
}

function pagination(cursor) {
  if (cursor === undefined) return {};
  check(isCursor(cursor), 'cursor');
  return { cursor };
}

function parseURL(value, base, allowLocal = false) {
  check(typeof value === 'string' && /^https?:\/\/[^/?#]+/i.test(value) &&
    !/[\s\\#\x00-\x1f\x7f]/.test(value) && !value.split('/')[2].includes('@'), 'URL');
  check(URL.canParse(value), 'URL');
  const url = new URL(value);
  check(!url.username && !url.password, 'URL');
  if (base) check(/^https?:\/\/[^/?#]+\/?$/i.test(value), 'base URL');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  check(url.protocol === 'https:' || (allowLocal && local && url.protocol === 'http:'), 'URL protocol');
  return url.origin;
}

// Inspect descriptors before stringify can invoke toJSON, drop fields or fill holes.
// Count a lower bound on bytes during traversal to bound shared-subtree expansion.
function serialize(body) {
  let budget = BODY_LIMIT;
  const active = new Set();
  function visit(value) {
    budget -= typeof value === 'string' ? value.length + 2 : 1;
    check(budget >= 0, 'request size');
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return;
    const array = Array.isArray(value);
    check((array || isRecord(value)) && !active.has(value), 'JSON value');
    active.add(value);
    const keys = Reflect.ownKeys(value);
    if (array) check(Object.getPrototypeOf(value) === Array.prototype &&
      keys.length === value.length + 1, 'JSON array');
    for (const k of keys) {
      if (array && k === 'length') continue;
      const prop = Object.getOwnPropertyDescriptor(value, k);
      check(typeof k === 'string' && prop.enumerable && Object.hasOwn(prop, 'value'), 'JSON property');
      if (array) check(/^(0|[1-9]\d*)$/.test(k) && Number(k) < value.length, 'JSON index');
      else budget -= k.length + 3;
      visit(prop.value);
    }
    active.delete(value);
  }
  try {
    visit(body);
    const json = JSON.stringify(body);
    check(Buffer.byteLength(json) <= BODY_LIMIT, 'request size');
    return json;
  } catch {
    throw new TypeError('HookBridge requires JSON data within 256 KiB');
  }
}

// ---- Response contracts ---------------------------------------------------

const accepted = value => value.status === 'accepted' && isId(value.eventId);
const page = valid => value => Array.isArray(value.items) &&
  value.items.every(item => isRecord(item) && valid(item)) &&
  (value.nextCursor == null || isCursor(value.nextCursor));

function batchReceipt(keys, value) {
  if (!Array.isArray(value.results) || value.results.length !== keys.size) return false;
  const missing = new Set(keys);
  return value.results.every(item => isRecord(item) && missing.delete(item.idempotencyKey) &&
    (accepted(item) || (item.status === 'rejected' && isText(item.code) && typeof item.retryable === 'boolean')));
}

function decodeJSON(bytes) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  // JSON.parse can produce Infinity for numeric overflow such as 1e400.
  return JSON.parse(text, (_, value) => {
    check(typeof value !== 'number' || Number.isFinite(value), 'JSON number');
    return value;
  });
}

async function readJSON(response) {
  const chunks = [];
  let size = 0;
  if (!response.body) return null;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > RESPONSE_LIMIT) return null; // Iterator close cancels the stream.
    chunks.push(chunk);
  }
  try {
    return decodeJSON(Buffer.concat(chunks, size));
  } catch {
    return null;
  }
}

// ---- Shared transport, acknowledgement and retransmission -----------------

const transient = new Set([408, 429, 500, 502, 503, 504]);

function retryAfter(header) {
  if (!header) return 0;
  if (/^\d+$/.test(header)) return Number(header) * 1000;
  // Accept HTTP dates (including obsolete RFC 850 and asctime forms), never
  // locale dates or strings like "-1" which Date.parse also accepts.
  const standard = /^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d\d:\d\d:\d\d GMT$/;
  const legacy = /^[A-Za-z]+, \d{2}-[A-Za-z]{3}-\d{2} \d\d:\d\d:\d\d GMT$/;
  const asctime = /^[A-Za-z]{3} [A-Za-z]{3} [ \d]\d \d\d:\d\d:\d\d \d{4}$/;
  if (!standard.test(header) && !legacy.test(header) && !asctime.test(header)) return 0;
  const time = Date.parse(asctime.test(header) ? header + ' GMT' : header);
  return Number.isFinite(time) ? Math.max(0, time - Date.now()) : 0;
}

function httpError(status, keyed, write) {
  let code = 'HTTP_ERROR';
  if (status === 401) code = 'AUTHENTICATION_ERROR';
  if (status === 403) code = 'AUTHORIZATION_ERROR';
  if (status === 409 && keyed) code = 'IDEMPOTENCY_CONFLICT';
  return new WebhookError('HookBridge HTTP request failed', {
    status, code, retryable: transient.has(status),
    outcomeUnknown: write && (status === 408 || status >= 500 || status < 400),
  });
}

function cancelled(attempts, outcomeUnknown) {
  return new WebhookError('HookBridge request cancelled', {
    code: 'REQUEST_CANCELLED', attempts, outcomeUnknown,
  });
}

// Do not retain native error messages, URLs, headers, response bodies or abort reasons.
function networkFailure(error, timedOut, status, write) {
  const code = error?.cause?.code;
  const permanent = typeof code === 'string' &&
    /^(?:ERR_TLS_|ERR_SSL_|CERT_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_|ERR_INVALID_)/.test(code);
  const known = ['ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT',
    'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED'];
  return new WebhookError(timedOut ? 'HookBridge request timed out' : 'HookBridge network failure', {
    code: timedOut ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR', status,
    retryable: timedOut || !permanent, outcomeUnknown: write,
    cause: new Error(known.includes(code) ? code : 'Fetch interrupted'),
  });
}

class Transport {
  #origin;
  #token;
  #timeout;
  #retries;

  constructor(config, admin = false) {
    const fields = ['baseURL', 'apiKey', 'timeoutMs', 'maxRetries', 'allowLocalHttp'];
    if (admin) fields.push('projectId');
    record(config, 'client configuration', fields);
    const { baseURL, apiKey, timeoutMs = 10000, maxRetries = 3, allowLocalHttp = false } = config;
    check(typeof allowLocalHttp === 'boolean', 'allowLocalHttp');
    check(typeof apiKey === 'string' && /^[\x21-\x7e]+$/.test(apiKey), 'API credential');
    integer(timeoutMs, 1, 60000, 'timeoutMs');
    integer(maxRetries, 0, 5, 'maxRetries');
    this.#origin = parseURL(baseURL, true, allowLocalHttp);
    this.#token = apiKey;
    this.#timeout = timeoutMs;
    this.#retries = maxRetries;
  }

  async request(path, { method = 'GET', body, query, signal, token, batch = false,
    status = 200, valid, allowEmpty = false, ack = false } = {}) {
    const url = new URL(path, this.#origin);
    check(url.origin === this.#origin, 'request origin');
    if (query) url.search = new URLSearchParams(query).toString();
    const headers = { Authorization: `Bearer ${this.#token}`, Accept: 'application/json' };
    const json = body === undefined ? undefined : serialize(body);
    if (json !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers['Idempotency-Key'] = token;
    const write = method !== 'GET';
    const keyed = Boolean(token || batch);
    const safe = !write || keyed;
    let unknown = false;

    for (let attempt = 1; ; attempt++) {
      if (signal?.aborted) throw cancelled(attempt - 1, unknown);
      const controller = new AbortController();
      const abort = () => controller.abort();
      const timer = setTimeout(abort, this.#timeout);
      let error, response, minimum = 0;
      try {
        signal?.addEventListener('abort', abort, { once: true });
        response = await fetch(url, { method, headers, body: json, redirect: 'manual', signal: controller.signal });
        if (!response.ok) {
          error = httpError(response.status, keyed, write);
          minimum = retryAfter(response.headers.get('retry-after'));
        } else {
          if (allowEmpty && response.status === 204) return null;
          if (response.status === status) {
            const value = await readJSON(response);
            if (isRecord(value) && valid(value)) return value;
          }
          error = new WebhookError('Invalid HookBridge success response', {
            code: ack ? 'ACKNOWLEDGEMENT_ERROR' : 'INVALID_RESPONSE',
            status: response.status, outcomeUnknown: write,
          });
        }
      } catch (cause) {
        if (signal?.aborted) throw cancelled(attempt, write);
        error = networkFailure(cause, controller.signal.aborted, response?.status ?? 0, write);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        if (response?.body && !response.bodyUsed) await response.body.cancel().catch(() => {});
      }

      unknown ||= error.outcomeUnknown;
      error.outcomeUnknown = unknown;
      error.attempts = attempt;
      error.retryable &&= safe;
      if (!error.retryable || attempt > this.#retries || minimum > 60000) throw error;
      const ceiling = Math.min(10000, 500 * 2 ** (attempt - 1));
      const delay = Math.max(minimum, Math.floor(Math.random() * (ceiling + 1)));
      try {
        await sleep(delay, undefined, { signal });
      } catch {
        throw cancelled(attempt, unknown);
      }
    }
  }
}

// ---- Producer and monitoring ----------------------------------------------

/** @returns {string} A random UUID for one logical operation. Persist before sending. */
export function generateIdempotencyKey() {
  return randomUUID();
}

/** Producer and read-only monitoring client. */
export class Webhook {
  #http;

  /**
   * @param {ClientConfig} config Producer credential and API origin
   * @throws {TypeError} Invalid configuration
   */
  constructor(config) {
    this.#http = new Transport(config);
  }

  /**
   * @param {string} event Event type
   * @param {object} data JSON record
   * @param {PublishOptions} [options] Metadata, stable key and cancellation
   * @returns {Promise<Receipt>} Ingestion acknowledgement
   * @throws {TypeError|WebhookError} Invalid input or request failure
   */
  async publish(event, data, options = {}) {
    record(options, 'publication options', ['idempotencyKey', 'correlationId', 'causationId', 'signal']);
    const { signal, idempotencyKey = generateIdempotencyKey(), ...metadata } = options;
    check(signal === undefined || signal instanceof AbortSignal, 'signal');
    const body = { event, data, ...metadata };
    validateEvent(body);
    return this.#http.request('/v1/events', {
      method: 'POST', body, token: key(idempotencyKey), signal, status: 202, valid: accepted, ack: true,
    });
  }

  /**
   * @param {BatchItem[]} items One to 100 independently keyed events
   * @returns {Promise<{results:Result[]}>} Inspect each result by key
   * @throws {TypeError|WebhookError} Invalid batch or request failure
   */
  async publishBatch(items) {
    check(Array.isArray(items) && items.length >= 1 && items.length <= 100, 'batch length');
    const keys = new Set();
    for (const item of items) {
      record(item, 'batch item', ['event', 'data', 'correlationId', 'causationId', 'idempotencyKey']);
      validateEvent(item);
      const token = key(item.idempotencyKey);
      check(!keys.has(token), 'duplicate batch key');
      keys.add(token);
    }
    return this.#http.request('/v1/events/batch', {
      method: 'POST', body: { events: items }, batch: true, ack: true, valid: v => batchReceipt(keys, v),
    });
  }

  /**
   * @param {string} eventId Accepted event
   * @returns {Promise<{eventId:string,status:string}>} Backend status and routing detail
   * @throws {TypeError|WebhookError} Invalid ID or request failure
   */
  async getEventStatus(eventId) {
    return this.#http.request(`/v1/events/${id(eventId)}`, {
      valid: v => v.eventId === eventId && isText(v.status),
    });
  }

  /**
   * @param {string} eventId Accepted event
   * @param {string} [cursor] Opaque page token
   * @returns {Promise<Page>} Destination delivery records
   * @throws {TypeError|WebhookError} Invalid input or request failure
   */
  async getDeliveries(eventId, cursor) {
    return this.#http.request('/v1/deliveries', {
      query: { eventId: id(eventId), ...pagination(cursor) },
      valid: page(v => isId(v.deliveryId) && isText(v.status) &&
        (v.eventId === undefined || v.eventId === eventId)),
    });
  }

  /**
   * @param {string} deliveryId Delivery to inspect
   * @param {string} [cursor] Opaque page token
   * @returns {Promise<Page>} Backend transmission attempts
   * @throws {TypeError|WebhookError} Invalid input or request failure
   */
  async getDeliveryAttempts(deliveryId, cursor) {
    return this.#http.request(`/v1/deliveries/${id(deliveryId)}/attempts`, {
      query: pagination(cursor),
      valid: page(v => isId(v.attemptId) && (v.deliveryId === undefined || v.deliveryId === deliveryId)),
    });
  }

  /**
   * @returns {Promise<{status:string}|null>} API liveness only, null on 204
   * @throws {WebhookError} Request failure
   */
  async healthCheck() {
    return this.#http.request('/v1/health/live', { allowEmpty: true, valid: v => isText(v.status) });
  }
}

// ---- Management -----------------------------------------------------------

/** Project management client. Supply a separate management token. */
export class WebhookAdmin {
  #http;
  #project;

  /**
   * @param {ClientConfig & {projectId:string}} config Management access
   * @throws {TypeError} Invalid configuration
   */
  constructor(config) {
    this.#http = new Transport(config, true);
    this.#project = `/v1/projects/${id(config.projectId)}`;
  }

  #create(resource, body, field) {
    return this.#http.request(`${this.#project}/${resource}`, {
      method: 'POST', body, status: 201, valid: v => isId(v[field]),
    });
  }

  /**
   * @param {{name:string, producerServiceId:string, schema:object}} config Object schema
   * @returns {Promise<{eventTypeId:string}>} Registration
   * @throws {TypeError|WebhookError} Invalid input or request failure
   */
  async registerEvent(config) {
    record(config, 'event configuration', ['name', 'producerServiceId', 'schema']);
    eventName(config.name);
    id(config.producerServiceId);
    const { schema } = config;
    record(schema, 'schema');
    check(schema.type === 'object', 'schema type');
    if (schema.properties !== undefined) {
      record(schema.properties, 'schema properties');
      check(Object.values(schema.properties).every(v => isRecord(v) || typeof v === 'boolean'), 'property schema');
    }
    const required = schema.required;
    if (required !== undefined) {
      check(Array.isArray(required) && required.every(isText) &&
        new Set(required).size === required.length, 'schema required fields');
    }
    return this.#create('event-types', config, 'eventTypeId');
  }

  /**
   * @param {{serviceId:string,url:string,timeoutMs?:number}} config HTTPS endpoint
   * @returns {Promise<{destinationId:string}>} Registered destination
   * @throws {TypeError|WebhookError} Invalid input or request failure
   */
  async registerDestination(config) {
    record(config, 'destination', ['serviceId', 'url', 'timeoutMs']);
    const { serviceId, url, timeoutMs = 5000 } = config;
    id(serviceId);
    parseURL(url, false);
    integer(timeoutMs, 1, 60000, 'destination timeout');
    return this.#create('destinations', { serviceId, url, timeoutMs }, 'destinationId');
  }

  /**
   * @param {string} destinationId Registered destination
   * @returns {Promise<{destinationId:string,status:'pending'}>} Challenge started
   * @throws {TypeError|WebhookError} Invalid ID or request failure
   */
  async verifyDestination(destinationId) {
    return this.#http.request(`${this.#project}/destinations/${id(destinationId)}/verify`, {
      method: 'POST', status: 202, ack: true, valid: v => v.destinationId === destinationId && v.status === 'pending',
    });
  }

  /**
   * @param {{eventTypeId:string,destinationId:string,filter?:object,retryPolicy?:object}} config Routing rule
   * @returns {Promise<{subscriptionId:string}>} Created subscription
   * @throws {TypeError|WebhookError} Invalid input or request failure
   */
  async createSubscription(config) {
    record(config, 'subscription', ['eventTypeId', 'destinationId', 'filter', 'retryPolicy']);
    id(config.eventTypeId);
    id(config.destinationId);
    if (config.filter !== undefined) record(config.filter, 'filter');
    if (config.retryPolicy !== undefined) record(config.retryPolicy, 'retry policy');
    return this.#create('subscriptions', config, 'subscriptionId');
  }

  /**
   * @param {string} deliveryId Original delivery
   * @param {string} reason Audit explanation
   * @param {string} [replayKey] Stable key for this replay request
   * @returns {Promise<Receipt & {deliveryId:string}>} New delivery scheduled
   * @throws {TypeError|WebhookError} Invalid input or request failure
   */
  async replayDelivery(deliveryId, reason, replayKey = generateIdempotencyKey()) {
    check(isText(reason), 'replay reason');
    return this.#http.request(`/v1/deliveries/${id(deliveryId)}/replay`, {
      method: 'POST', body: { reason }, token: key(replayKey), status: 202, ack: true,
      valid: v => accepted(v) && isId(v.deliveryId) && v.deliveryId !== deliveryId,
    });
  }

  // ---- Workflow definitions and instance monitoring ------------------------

  /**
   * @param {{name:string,trigger:string,steps:Step[],dependencies:[string,string][]}} config Workflow DAG
   * @returns {Promise<{workflowId:string}>} New draft
   * @throws {TypeError|WebhookError} Invalid graph or request failure
   */
  async createWorkflow(config) {
    validateWorkflow(config);
    return this.#create('workflows', config, 'workflowId');
  }

  /**
   * @param {string} workflowId Draft to publish
   * @returns {Promise<{workflowId:string,version:number}>} Published version
   * @throws {TypeError|WebhookError} Invalid ID or request failure
   */
  async publishWorkflow(workflowId) {
    return this.#http.request(`${this.#project}/workflows/${id(workflowId)}/publish`, {
      method: 'POST', valid: v => v.workflowId === workflowId && Number.isSafeInteger(v.version) && v.version > 0,
    });
  }

  /**
   * @param {string} [cursor] Opaque page token
   * @returns {Promise<Page>} Backend workflow definitions
   * @throws {TypeError|WebhookError} Invalid cursor or request failure
   */
  async listWorkflows(cursor) {
    return this.#http.request(`${this.#project}/workflows`, {
      query: pagination(cursor), valid: page(v => isId(v.workflowId)),
    });
  }

  /**
   * @param {{correlationId?:string,status?:string,cursor?:string}} [filters] Instance filters
   * @returns {Promise<Page>} Matching backend workflow instances
   * @throws {TypeError|WebhookError} Invalid filters or request failure
   */
  async listInstances(filters = {}) {
    record(filters, 'instance filters', ['correlationId', 'status', 'cursor']);
    const query = {};
    for (const field of ['correlationId', 'status']) {
      if (filters[field] !== undefined) query[field] = id(filters[field]);
    }
    return this.#http.request(`${this.#project}/workflow-instances`, {
      query: { ...query, ...pagination(filters.cursor) },
      valid: page(v => isId(v.instanceId) && isText(v.status)),
    });
  }

  /**
   * @param {string} instanceId Workflow instance
   * @returns {Promise<{instanceId:string,status:string}>} Backend execution detail
   * @throws {TypeError|WebhookError} Invalid ID or request failure
   */
  async getInstance(instanceId) {
    return this.#http.request(`${this.#project}/workflow-instances/${id(instanceId)}`, {
      valid: v => v.instanceId === instanceId && isText(v.status),
    });
  }
}

// Kahn's algorithm avoids recursion on a long dependency chain.
function validateWorkflow(config) {
  record(config, 'workflow', ['name', 'trigger', 'steps', 'dependencies']);
  const { name, trigger, steps, dependencies } = config;
  check(isText(name), 'workflow name');
  eventName(trigger);
  check(Array.isArray(steps) && steps.length && Array.isArray(dependencies), 'workflow graph');
  const nodes = new Map();
  for (const step of steps) {
    record(step, 'step', ['key', 'event', 'producer', 'deadlineMs']);
    check(!nodes.has(id(step.key)), 'duplicate step key');
    eventName(step.event);
    check(isText(step.producer), 'producer');
    integer(step.deadlineMs, 0, Number.MAX_SAFE_INTEGER, 'deadlineMs');
    nodes.set(step.key, { incoming: 0, next: [] });
  }
  for (const edge of dependencies) {
    check(Array.isArray(edge) && edge.length === 2, 'dependency');
    const [from, to] = edge;
    check(from !== to && nodes.has(from) && nodes.has(to), 'dependency reference');
    nodes.get(from).next.push(nodes.get(to));
    nodes.get(to).incoming++;
  }
  const ready = [...nodes.values()].filter(node => node.incoming === 0);
  let visited = 0;
  while (ready.length) {
    const node = ready.pop();
    visited++;
    for (const child of node.next) {
      if (--child.incoming === 0) ready.push(child);
    }
  }
  check(visited === nodes.size, 'cyclic workflow');
}

// ---- Webhook authentication and receiver ----------------------------------

function signingConfig({ secrets, toleranceSeconds = 300 }) {
  const keys = Array.isArray(secrets) ? [...secrets] : [secrets];
  check(keys.length >= 1 && keys.length <= 2 && keys.every(secret =>
    isText(secret) && secret.isWellFormed() && Buffer.byteLength(secret) >= 32), 'signing secrets');
  integer(toleranceSeconds, 1, 900, 'signature tolerance');
  return { keys, toleranceSeconds };
}

function authenticate({ rawBody, timestamp, deliveryId, signature }, { keys, toleranceSeconds }) {
  const invalid = () => new WebhookError('HookBridge authentication failed', {
    status: 401, code: 'SIGNATURE_INVALID',
  });
  if (!Buffer.isBuffer(rawBody) || rawBody.length > BODY_LIMIT ||
      !isId(deliveryId) || typeof timestamp !== 'string' || !/^(0|[1-9]\d{0,14})$/.test(timestamp) ||
      typeof signature !== 'string' || !/^[0-9a-fA-F]{64}$/.test(signature)) throw invalid();

  const supplied = Buffer.from(signature, 'hex');
  let match = 0;
  for (const secret of keys) {
    const expected = createHmac('sha256', secret)
      .update(`${timestamp}.${deliveryId}.`).update(rawBody).digest();
    // The hex check fixes both lengths at 32. Compare every configured key.
    match |= Number(timingSafeEqual(expected, supplied));
  }
  if (!match) throw invalid();
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > toleranceSeconds) {
    throw new WebhookError('HookBridge timestamp outside tolerance', { status: 401, code: 'TIMESTAMP_EXPIRED' });
  }
}

/**
 * @param {SigningConfig & {rawBody:Buffer,timestamp:string,deliveryId:string,signature:string}} input Original bytes and headers
 * @returns {boolean} False for malformed inputs, failed authentication or stale timestamps
 */
export function verifySignature(input) {
  try {
    authenticate(input, signingConfig(input));
    return true;
  } catch {
    return false;
  }
}

function signedHeader(headers, suffix) {
  const name = 'x-hookbridge-' + suffix;
  if (headers instanceof Headers) return headers.get(name);
  if (!isRecord(headers)) return undefined;
  const fields = Object.keys(headers).filter(k => k.toLowerCase() === name);
  // Node joins repeated custom headers with commas. All three grammars reject commas.
  if (fields.length !== 1) return undefined;
  return Object.getOwnPropertyDescriptor(headers, fields[0]).value;
}

function verified(rawBody, headers, config) {
  const deliveryId = signedHeader(headers, 'delivery-id');
  authenticate({
    rawBody, deliveryId,
    timestamp: signedHeader(headers, 'timestamp'),
    signature: signedHeader(headers, 'signature'),
  }, config);
  try {
    const payload = decodeJSON(rawBody);
    record(payload, 'payload');
    id(payload.eventId);
    validateEvent(payload);
    return { payload, deliveryId };
  } catch {
    throw new WebhookError('Invalid signed HookBridge payload', { status: 400, code: 'PAYLOAD_INVALID' });
  }
}

/**
 * @param {SigningConfig & {rawBody:Buffer,headers:Headers|object}} input Raw request and signing configuration
 * @returns {Verified} Authenticated envelope and delivery ID
 * @throws {TypeError|WebhookError} Invalid configuration, failed authentication (401) or invalid payload (400)
 */
export function verifyWebhook(input) {
  record(input, 'verification input');
  return verified(input.rawBody, input.headers, signingConfig(input));
}

/**
 * @param {SigningConfig & {processOnce:(event:Verified)=>Promise<void>}} config Resolve after durable commit, including duplicates
 * @returns {(req:object,res:object)=>Promise<void>} Express handler for an uncompressed Buffer
 * @throws {TypeError} Invalid middleware configuration
 */
export function createWebhookHandler(config) {
  record(config, 'middleware configuration', ['secrets', 'toleranceSeconds', 'processOnce']);
  const { processOnce } = config;
  check(typeof processOnce === 'function', 'processOnce callback');
  const signing = signingConfig(config);
  return async function handleWebhook(req, res) {
    let event;
    try {
      event = verified(req.body, req.headers, signing);
    } catch (error) {
      const status = error instanceof WebhookError ? error.status : 503;
      res.status(status).end();
      return;
    }
    try {
      await processOnce(event);
    } catch {
      res.status(503).end();
      return;
    }
    res.status(204).end();
  };
}
