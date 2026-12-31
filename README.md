# HookBridge SDK

HookBridge helps Node.js services publish events, receive signed webhooks and inspect delivery and distributed workflow progress. This ES module runs in your application process. Importing it opens no ports, starts no workers and performs no network I/O.

**Integration status** — Tested against loopback HTTP servers and mock callbacks. Read the [wire contract](API_CONTRACT.md) for proposed response schemas and the [architecture](ARCHITECTURE.md) for acknowledgement and failure flows. Confirm the contract with the backend before using production data.

## Direct import

Use Node.js 22 or 24 with native Fetch. Keep `hookbridge-sdk/hookbridge.mjs` beside your application directory or copy the file into it and adjust the relative path. No npm installation, package manifest or other runtime module is required. The examples below assume an application `.mjs` file in the parent of `hookbridge-sdk/`.

```js
import {
  Webhook, WebhookAdmin, WebhookError, generateIdempotencyKey,
  verifySignature, verifyWebhook, createWebhookHandler,
} from './hookbridge-sdk/hookbridge.mjs';

const client = new Webhook({
  baseURL: process.env.HOOKBRIDGE_URL,
  apiKey: process.env.HOOKBRIDGE_API_KEY,
  timeoutMs: 10000,
  maxRetries: 3,
  allowLocalHttp: false,
});
```

Both clients validate options immediately. Pass values explicitly. The SDK never reads the environment directly.

| Option | Meaning |
| --- | --- |
| `baseURL` | Required HTTPS origin, optional trailing slash. Exclude credentials, paths, query strings and fragments. |
| `apiKey` | Required visible ASCII bearer credential without whitespace. Use `HOOKBRIDGE_API_KEY` for producers and `HOOKBRIDGE_ADMIN_TOKEN` for management. |
| `projectId` | Required only on `WebhookAdmin`. Set from `HOOKBRIDGE_PROJECT_ID`. |
| `timeoutMs` | Per-attempt limit including reading the response. Integer 1–60000, default 10000. |
| `maxRetries` | Additional attempts, integer 0–5, default 3. |
| `allowLocalHttp` | Default false. True allows HTTP for localhost, 127.0.0.1 or [::1] during development. Registered destinations still require HTTPS. |

Keep management credentials out of producer processes. Supply signing secrets only to receivers. Use a secret manager or protected environment variables and avoid logging headers, bodies or tokens.

## Publish and recover

Use a stable key for one business event. For a simple call, `await client.publish('order.created.v1', {orderId: 'ORD101'})` generates a new UUID. Every independent call without a key represents a new publication.

For crash recovery, persist the event, metadata and key in your application outbox in the same transaction as the business change. The example assumes application-provided storage methods and a committed row. Reuse the stored row on restart.

```js
const publication = {
  event: 'payment.succeeded.v1',
  data: { orderId: 'ORD101', paymentId: 'PAY501', amountMinor: 150000, currency: 'INR' },
  correlationId: 'checkout-ORD101',
  causationId: null,
  idempotencyKey: generateIdempotencyKey(),
};

async function sendCommitted(row, outbox, signal) {
  const { event, data, correlationId, causationId, idempotencyKey } = row;
  try {
    const receipt = await client.publish(event, data, {
      correlationId, causationId, idempotencyKey, signal,
    });
    await outbox.markAccepted(idempotencyKey, receipt.eventId);
    return receipt;
  } catch (error) {
    if (error instanceof WebhookError) {
      await outbox.recordFailure(idempotencyKey, {
        code: error.code, attempts: error.attempts,
        retryable: error.retryable, outcomeUnknown: error.outcomeUnknown,
      });
    }
    throw error;
  }
}
```

A validated HTTP 202 with `{eventId, status: "accepted"}` acknowledges ingestion. The backend must already have committed event and routing/outbox data. Delivery, consumer processing and workflow completion are separate milestones. UUIDs identify operations. Duplicate prevention depends on atomic tenant-scoped idempotency in the backend. An identical retry returns the original receipt. Changed content with the same key must conflict.

Pass an `AbortController`'s `signal` to `publish` and call `controller.abort()` to interrupt a send or pending backoff. A cancelled in-flight request may already have committed remotely.

### Batch outcomes

Use 1–100 stored publications, each with a distinct explicit key. The 256 KiB UTF-8 serialized limit includes the whole wrapper. Data must be a JSON record. Nested arrays are allowed. Avoid undefined values, dates, custom serializers, getters, cycles, sparse arrays and non-finite numbers.

```js
async function sendBatch(rows, outbox) {
  const { results } = await client.publishBatch(rows);
  for (const result of results) {
    if (result.status === 'accepted') {
      await outbox.markAccepted(result.idempotencyKey, result.eventId);
    } else {
      await outbox.recordFailure(result.idempotencyKey, result);
    }
  }
}
```

HTTP 200 can contain rejections. Match outcomes by key. An explicit partial result ends automatic retries. Only retry suitable failures under the backend contract. A lost response can trigger an identical full-batch retry because the backend must deduplicate each item atomically.

## Receive signed events with Express

Express belongs to the consuming application. Mount its raw parser before global JSON middleware. Disable inflation and ensure proxies preserve request bytes. The example assumes an existing `app` or server and an application database adapter `db`. The adapter must commit before its transaction promise resolves.

```js
import express from 'express';

const app = express();
app.post('/hooks/payment',
  express.raw({ type: 'application/json', limit: '256kb', inflate: false }),
  createWebhookHandler({
    secrets: process.env.HOOKBRIDGE_SIGNING_SECRET,
    toleranceSeconds: 300,
    async processOnce({ payload, deliveryId }) {
      await db.transaction(async tx => {
        // Atomic INSERT with a unique (consumer, eventId) constraint.
        // Wait for competing transactions to commit or roll back.
        const inserted = await tx.inbox.insertIfAbsent('orders', payload.eventId, deliveryId);
        if (!inserted) return;
        await tx.orders.confirmPayment(payload.data.orderId, payload.data.paymentId);
        await tx.outbox.insert({
          event: 'order.confirmed.v1',
          data: { orderId: payload.data.orderId },
          correlationId: payload.correlationId ?? null,
          causationId: payload.eventId,
          idempotencyKey: generateIdempotencyKey(),
        });
      });
    },
  }),
);
app.use(express.json());
```

The inbox insert, business update and any outgoing event record must share a durable transaction. A rollback must undo the claim so another attempt can succeed. A committed duplicate resolves without applying the change again. Use a business identifier where distinct event IDs can represent one operation. External side effects need their own idempotency strategy.

| HTTP response | Meaning |
| --- | --- |
| 204 | Callback resolved after commit or confirmed a committed duplicate |
| 401 | Missing, ambiguous, invalid or expired authentication, or missing raw bytes |
| 400 | Authenticated bytes contain invalid JSON or an invalid event envelope |
| 503 | Processing or unexpected verification failure. The backend controls subsequent attempts. |

### Signature and replay checks

`verifySignature({rawBody, timestamp, deliveryId, signature, secrets, toleranceSeconds})` returns a boolean. Pass a Buffer up to 256 KiB, a Unix-seconds header string and 64 hex digits. HMAC-SHA256 covers the timestamp, a dot, the delivery ID, a dot and the exact body bytes. All configured keys are compared using equal-length constant-time comparisons.

`verifyWebhook({rawBody: req.body, headers: req.headers, secrets})` authenticates before parsing and returns `{payload, deliveryId}`. Supply a string secret or `[current, previous]` during rotation. Each must contain at least 32 UTF-8 bytes. Use high-entropy independent keys. Retire old secrets after the rotation window. Keep clocks synchronized. The default tolerance is 300 seconds in either direction, configurable from 1 to 900.

A valid request can be replayed inside the freshness window. Durable deduplication is essential. Automatic retries retain delivery and event IDs. Authorized replay creates a fresh delivery ID for the original event. In both cases the backend signs again. Plan for at-least-once delivery attempts with bounded retries. A service outage can exhaust the backend's policy before any successful processing.

## Administration

```js
const admin = new WebhookAdmin({
  baseURL: process.env.HOOKBRIDGE_URL,
  apiKey: process.env.HOOKBRIDGE_ADMIN_TOKEN,
  projectId: process.env.HOOKBRIDGE_PROJECT_ID,
});
const type = await admin.registerEvent({
  name: 'payment.succeeded.v1', producerServiceId: 'SERVICE001',
  schema: { type: 'object', required: ['orderId', 'paymentId'],
    properties: { orderId: { type: 'string' }, paymentId: { type: 'string' } } },
});
const destination = await admin.registerDestination({
  serviceId: 'SERVICE002', url: 'https://orders.example.com/hooks/payment', timeoutMs: 5000,
});
await admin.verifyDestination(destination.destinationId);
```

Wait for backend confirmation of ownership before creating the subscription. The verification call only starts the challenge. The backend owns DNS checks, SSRF protection, authorization, schema enforcement and routing.

```js
await admin.createSubscription({
  eventTypeId: type.eventTypeId, destinationId: destination.destinationId,
});
```

After fixing a failed destination, request an audited replay with `await admin.replayDelivery(deliveryId, 'Orders database restored', storedReplayKey)`. Store a distinct replay key before invoking it. A 202 schedules work. Check the returned delivery ID for progress.

## Workflow monitoring

Propagate one correlation ID through a distributed operation. Use each preceding event ID as the next causation ID. Workflows are evaluated on the backend.

```js
const draft = await admin.createWorkflow({
  name: 'checkout', trigger: 'payment.succeeded.v1',
  steps: [
    { key: 'paid', event: 'payment.succeeded.v1', producer: 'Payment', deadlineMs: 0 },
    { key: 'confirmed', event: 'order.confirmed.v1', producer: 'Order', deadlineMs: 30000 },
  ],
  dependencies: [['paid', 'confirmed']],
});
await admin.publishWorkflow(draft.workflowId);
const page = await admin.listInstances({ correlationId: 'checkout-ORD101' });
for (const item of page.items) {
  const instance = await admin.getInstance(item.instanceId);
  console.log(instance.instanceId, instance.status);
}
```

## Public API

The three classes are `Webhook`, `WebhookAdmin` and `WebhookError extends Error`. All client methods return promises. See [API_CONTRACT.md](API_CONTRACT.md) for required fields, status codes and proposed server behavior.

| Owner | Call | Result |
| --- | --- | --- |
| Webhook | `publish(event, data, options?)` | Accepted receipt |
| | `publishBatch(items)` | Per-key results |
| | `getEventStatus(eventId)` | Event and routing status |
| | `getDeliveries(eventId, cursor?)` | Delivery page |
| | `getDeliveryAttempts(deliveryId, cursor?)` | Attempt page |
| | `healthCheck()` | API liveness object or null on 204 |
| WebhookAdmin | `registerEvent(config)` | Event type registration |
| | `registerDestination(config)` | Destination registration |
| | `verifyDestination(destinationId)` | Pending challenge |
| | `createSubscription(config)` | Subscription |
| | `replayDelivery(deliveryId, reason, key?)` | Scheduled delivery |
| | `createWorkflow(config)` | Draft |
| | `publishWorkflow(workflowId)` | Immutable version receipt |
| | `listWorkflows(cursor?)` | Definitions page |
| | `listInstances(filters?)` | Page filtered by correlationId, status and cursor |
| | `getInstance(instanceId)` | Workflow execution detail |
| Standalone | `generateIdempotencyKey()` | Random UUID |
| | `verifySignature(input)` | Boolean |
| | `verifyWebhook(input)` | Authenticated event and delivery ID |
| | `createWebhookHandler(config)` | Async Express middleware |

Pages have `items` and an optional `nextCursor`. Pass the opaque cursor unchanged until absent or null. Liveness gives no assurance about databases, workers, Redis, destinations or workflow completion.

## Failure handling and limits

Invalid local arguments raise `TypeError`. The low-level boolean signature checker fails closed. `WebhookError` exposes `name`, `message`, `code`, `status` (0 without an HTTP status), `attempts`, `retryable`, `outcomeUnknown` and an optional sanitized `cause`. For uncertain writes, reconcile the original key or check backend records before taking action. Permanent rejections generally require correction. A later refusal cannot establish whether a prior attempt committed.

GETs, keyed publish/replay and per-item keyed batches may retry connection failures, timeouts or HTTP 408, 429, 500, 502, 503 and 504. Unsafe management writes stop after one attempt. Authentication failures, redirects, conflicts and malformed successes do not automatically retry. Retry exhaustion preserves the final category and retryability. A retryable error may have no automatic attempts left.

Each attempt has a new timeout. Full jitter selects 0 to `min(10000, 500 × 2^retryIndex)` milliseconds, starting at index zero. A valid Retry-After in seconds or HTTP-date form sets a minimum. Values above 60 seconds stop automatic retries. The default permits four total attempts. Backoff adds to total latency. Timers and retries disappear on process exit. Persistent publication recovery belongs in the producer outbox. Persistent delivery scheduling, attempt history, failed-delivery recovery and workflow deadlines belong to the backend.

## Verification

From the directory containing `hookbridge-sdk/`, run

```sh
node --check hookbridge-sdk/hookbridge.mjs
node --test hookbridge-sdk/tests/*.test.mjs
```

Tests use Node's built-in runner, temporary loopback ports and test doubles. They exercise protocol behavior without requiring Express, a database or a deployed backend. They cannot establish real persistence, tenant isolation or transaction guarantees.
