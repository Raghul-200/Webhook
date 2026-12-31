# HookBridge SDK wire contract

**Integration status** — The Module 3 brief specifies the routes, authentication, event signing, single ingestion receipt and acknowledgement semantics. No backend implementation or OpenAPI definition was available. All additional field names, constraints, result shapes and success codes below are **proposals tested with loopback mocks**. Confirm them before deployment. The SDK returns parsed responses with extension fields intact.

## Common rules

Use an HTTPS origin. Only explicit local development may use HTTP on localhost, 127.0.0.1 or [::1]. Each outbound call sends `Authorization: Bearer <credential>` and `Accept: application/json`. Bodies use UTF-8 and `Content-Type: application/json`. Single publish and replay also send `Idempotency-Key`. No cookies or redirects are required. The producer token covers publication and monitoring, the separate management token covers project operations and replay. No named scopes are defined yet. The backend must enforce operation permissions, project membership and tenant isolation, including on non-project routes.

Proposed common types

- `ID` matches `^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$`. This includes project, step, correlation and delivery IDs. Keys use the same alphabet up to 255 characters. Event names use `^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$`.
- `object` means a JSON record. Data must be a record with JSON values only. Maximum serialized body is 262144 bytes including wrappers. SDK response limit is 1 MiB after decoding. Receipt and page validation checks required fields below. Optional backend detail fields are passed through.
- `Page<T>` is `{items: T[], nextCursor?: string | null}`. Omit the cursor for the first page. Pass a returned nonempty opaque cursor as-is for the next page. Absent or null ends traversal. Cursors allow up to 2048 characters without control characters. The SDK URL-encodes parameters once.
- `Event` is `{event: name, data: object, correlationId?: ID | null, causationId?: ID | null}`. Omitted metadata stays omitted. Causation refers to the prior event. Status strings are nonempty. A `?` denotes an optional field.

## Producer and monitoring

| Request | Body | Valid success |
| --- | --- | --- |
| POST /v1/events | Event | 202 `{eventId: ID, status: "accepted"}` |
| POST /v1/events/batch | `{events: (Event & {idempotencyKey: key})[]}` | 200 `{results: Result[]}` |
| GET /v1/events/{eventId} | none | 200 `{eventId: ID, status: string}` matching the request |
| GET /v1/deliveries?eventId=ID&cursor=... | none | 200 Page of `{deliveryId: ID, status: string, eventId?: ID}` |
| GET /v1/deliveries/{deliveryId}/attempts?cursor=... | none | 200 Page of `{attemptId: ID, deliveryId?: ID}` |
| GET /v1/health/live | none | 200 `{status: string}` or empty 204 (returns null) |

The backend should include routingStatus, publishedAt, deliverySummary and correlation metadata in event detail. Delivery rows may include destinationId, acknowledged, attemptCount, retransmissionCount, lastAttemptAt, nextRetryAt, acknowledgedAt and failureReason. Attempt detail may include attemptNumber, sentAt, httpStatus, acknowledgementLatencyMs, durationMs, timedOut, errorCode, nextRetryAt and result. Liveness covers only API responsiveness.

### Ingestion and batch proposal

Accept only after atomically persisting the event and routing/outbox work. This acknowledges ingestion only. The backend must atomically bind tenant, operation and key to request content and receipt. Identical retries return the original receipt, including across concurrent requests. Changed content returns 409 or a per-item conflict. Confirm retention and payload equivalence rules with the backend. Use per-event keys across both publication routes.

A batch contains 1–100 distinct explicit keys. Each key must appear exactly once in the result, in any order. A rejected item requires a nonempty code and explicit retryable boolean. For example,

```json
{"results":[
  {"idempotencyKey":"k1","status":"accepted","eventId":"E1"},
  {"idempotencyKey":"k2","status":"rejected","code":"SCHEMA_INVALID","retryable":false}
]}
```

A 200 can include any mix of outcomes. Inspect every item. No item is automatically resubmitted after explicit results. Lost responses permit resending the identical batch only under atomic per-item idempotency. An inconsistent results array makes the outcome uncertain.

## Management

Here `P` expands to `/v1/projects/{projectId}`. Creation responses below use proposed HTTP 201. A request with no body omits Content-Type.

| Request | Body | Valid success |
| --- | --- | --- |
| POST P/event-types | `{name: eventName, producerServiceId: ID, schema: object}` | 201 `{eventTypeId: ID}` |
| POST P/destinations | `{serviceId: ID, url: HTTPS URL, timeoutMs?: integer}` | 201 `{destinationId: ID}` |
| POST P/destinations/{destinationId}/verify | none | 202 `{destinationId: ID, status: "pending"}` |
| POST P/subscriptions | `{eventTypeId: ID, destinationId: ID, filter?: object, retryPolicy?: object}` | 201 `{subscriptionId: ID}` |
| POST /v1/deliveries/{deliveryId}/replay | `{reason: nonblank string}` | 202 `{eventId: ID, deliveryId: new ID, status: "accepted"}` |
| POST P/workflows | Draft | 201 `{workflowId: ID}` |
| POST P/workflows/{workflowId}/publish | none | 200 `{workflowId: ID, version: positive integer}` |
| GET P/workflows?cursor=... | none | 200 Page of `{workflowId: ID, name?: string, version?: integer}` |
| GET P/workflow-instances?correlationId=...&status=...&cursor=... | none | 200 Page of `{instanceId: ID, status: string}` |
| GET P/workflow-instances/{instanceId} | none | 200 `{instanceId: ID, status: string}` matching the request |

Event schema is an object schema with `type: "object"`, optional properties map and unique required strings. Backend validation is authoritative. Destination URLs exclude fragments and credentials. Timeout defaults to 5000 ms (1–60000). Verification only starts a challenge. The backend handles ownership, DNS and SSRF controls.

Filter and retryPolicy are opaque JSON records. A proposed policy is `{"maxAttempts":5,"ackTimeoutMs":5000,"backoff":"exponential","initialDelayMs":500,"maxDelayMs":10000,"retryableStatuses":[408,429,500,502,503,504]}`. Confirm field semantics and limits before relying on this. The backend validates and applies the policy.

Replay requests use an explicit or generated key. The backend should audit the reason, bind the key to the tenant, original delivery and reason, preserve event ID and history, and return the same new delivery ID on identical retries. The 202 acknowledges scheduling only.

A Draft has `{name: string, trigger: eventName, steps: [{key: ID, event: eventName, producer: string, deadlineMs: integer}], dependencies: [[fromKey, toKey]]}`. Require nonempty unique steps, nonnegative deadlines and a directed acyclic graph over known keys. The backend validates trigger semantics and publishes immutable versions. All list parameters are optional except eventId on the delivery list. Status filters use the ID alphabet. Instance detail should include workflowId, version, correlationId, observedEvents, completedSteps, missingSteps and deadlines. Only the backend evaluates deadlines and completion.

## Failures and retries

Error bodies are ignored. Authentication (401), permission (403), conflict (409), bad input (400/422), missing resources (404), oversized bodies (413), redirects and other nonlisted statuses stop automatic retries. A keyed 409 indicates an idempotency conflict. Retry only network failures, local timeouts and HTTP 408/429/500/502/503/504, and only for GET, keyed publication, per-item keyed batch and keyed replay. No other write is automatically retried. A malformed success, wrong 2xx or missing receipt stops immediately. Reconcile uncertain writes using the original key or backend records.

## Inbound signed delivery

POST to the application's configured route with `Content-Type: application/json` and exactly one each of `X-HookBridge-Timestamp` (canonical decimal Unix seconds), `X-HookBridge-Delivery-Id` (ID), and `X-HookBridge-Signature` (64 hex digits). No bearer token is needed. Sign the concatenation of UTF-8 `timestamp + "." + deliveryId + "."` and the original uncompressed body bytes using HMAC-SHA256 with the UTF-8 secret. Body is Event plus `eventId: ID`. Maximum size is 256 KiB. Default clock tolerance is ±300 seconds (1–900 configurable).

A committed event or committed duplicate returns empty 204. Authentication/freshness errors return 401, malformed signed events 400 and processing failures 503. A body parser may reject oversize or compressed requests before middleware. Missing acknowledgement leaves retransmission to the backend. Automatic delivery retries preserve event and delivery IDs, allocate a new attempt ID and sign again with a fresh timestamp. Administrative replay keeps the event ID and changes the delivery ID. Both require durable consumer deduplication.
