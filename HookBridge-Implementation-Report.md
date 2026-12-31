# Module 3 implementation report

**Result** — The standalone HookBridge SDK is implemented in [hookbridge.mjs](./hookbridge.mjs). Node.js v24.22.3 passed the syntax check and all 60 tests. The integration evidence covers loopback HTTP servers, a synthetic TLS error and mock receiver callbacks. A live HookBridge deployment, database, Express server and Node.js 22 runtime were outside this verification run.

## Inspection and change scope

I inspected the active workspace, its Git status, the supplied Module 3 specification and available connected repository names. No existing checkout, earlier modules, SDK, backend route handlers, API specification or project-local instructions were available. The four optional legacy references listed in section 2 of the request, comprising the function reference, SDK source, client guide and earlier module, were unavailable in the workspace and the connected sources checked. I used the supplied brief as the source of requirements.

I created the following 12 project files and committed them locally in `hookbridge-sdk` as `d7805fe`. No existing user files were modified. This report sits alongside the SDK to preserve the requested project structure. The SDK has no npm package, runtime dependencies, server, publishing workflow or remote push.

```text
hookbridge-sdk/
├── hookbridge.mjs
├── README.md
├── API_CONTRACT.md
├── ARCHITECTURE.md
└── tests/
    ├── transport.test.mjs
    ├── publish.test.mjs
    ├── monitoring.test.mjs
    ├── admin.test.mjs
    ├── signature.test.mjs
    ├── receiver.test.mjs
    ├── workflow.test.mjs
    └── helpers/
        └── mock-server.mjs
```

## Public surface

The three classes are `Webhook` for production and monitoring, `WebhookAdmin` for separately authorized management operations and `WebhookError` for protocol, verification and transport errors. The test suite checks the seven named exports and prototype methods.

| Owner | Public functions and methods |
| --- | --- |
| Webhook (6) | `publish`, `publishBatch`, `getEventStatus`, `getDeliveries`, `getDeliveryAttempts`, `healthCheck` |
| WebhookAdmin (10) | `registerEvent`, `registerDestination`, `verifyDestination`, `createSubscription`, `replayDelivery`, `createWorkflow`, `publishWorkflow`, `listWorkflows`, `listInstances`, `getInstance` |
| Standalone (4) | `generateIdempotencyKey`, `verifySignature`, `verifyWebhook`, `createWebhookHandler` |

## Implementation decisions

**HTTP and concurrency.** Both clients compose a private transport. Constructor validation is offline. A client retains its credential in a private field. Each request has an independent serialized snapshot, headers, timer, attempt count and cancellation state. Path IDs use a restricted grammar and cursors go through URLSearchParams. Manual redirects prevent credential forwarding. Requests are capped at 256 KiB and successful response streams at 1 MiB. Unexpected response shapes stop the call.

**Acknowledgements.** A valid 202 ingestion receipt must contain an event ID and accepted status. It confirms the backend's acceptance under the contract. The SDK cannot independently prove durability. Batch results require a separate outcome for every input key, including explicit failures. The receiver waits for processOnce to resolve before sending an empty 204. It returns 401 for authentication failures, 400 for invalid signed events and 503 for processing failures. A 202 for verification or replay acknowledges initiation.

**Timeout and retransmission.** Each attempt gets a fresh abort deadline that covers fetch and body reading. Default timeout is 10 seconds, with three additional attempts. Safe operations retry transient network failures, deadlines and HTTP 408, 429, 500, 502, 503 and 504. A promise-based sleep uses exponential full jitter starting with a 500 ms ceiling and capped at 10 seconds. Retry-After supplies a floor in seconds or HTTP-date form. Values beyond 60 seconds stop automatic retry. Cancellation interrupts in-flight publication and retry sleep. Unsafe management writes are attempted once.

**Idempotency and uncertainty.** Single publication and replay accept stored keys or generate UUIDs. Batches require distinct caller keys. Retrying reuses exact serialized bytes. Malformed successful responses stop immediately. WebhookError reports the failure category, available status, attempts, retryability, uncertainty and a sanitized cause when useful. A later refusal cannot clear uncertainty from a previous lost acknowledgement. A producer outbox is needed to retain the request and key across restarts.

**Signatures and replay.** The receiver checks header uniqueness and format, verifies HMAC-SHA256 over the signed timestamp, delivery ID and exact bytes, compares all configured keys with timingSafeEqual, checks symmetric freshness and only then parses UTF-8 JSON. Rotation supports current and previous secrets. A fresh captured request can still be replayed. The consumer must atomically deduplicate by event or business identity and commit the business changes before resolving. Mock duplicate tests demonstrate callback ordering only.

**Workflow monitoring.** Draft validation checks names, step keys, producers, deadlines and dependency references. An iterative topological traversal detects cycles. Project-scoped methods retrieve definitions and instances, pass cursors and filters, and expose backend status. No SDK component executes workflows, schedules deadlines or infers business completion from delivery success.

## Verification and reproduction

Relevant commands executed from `/workspace` include

```sh
git rev-parse --show-toplevel
node --version
git init hookbridge-sdk
node --test hookbridge-sdk/tests/transport.test.mjs
node --check hookbridge-sdk/hookbridge.mjs
node --test hookbridge-sdk/tests/*.test.mjs
git -C hookbridge-sdk diff --cached --check
git -C hookbridge-sdk status --short
git -C hookbridge-sdk log -1 --oneline
```

The initial Git probe found no repository. Initialization was a one-time setup step. The last two Node commands are the complete repeatable verification sequence. I also imported the module, checked the README examples together with Node's syntax checker, checked relative Markdown links and confirmed a clean worktree after the local commit.

| Test file | Passed | Cases covered |
| --- | ---: | --- |
| transport | 31 | Public surface, constructor and credential isolation, retry classes, deadlines, lost responses, cancellation, jitter, response limits, redirects and redaction |
| publish | 8 | Receipt validation, exact size boundary, unsupported data, independent keys, complete and partial batches |
| monitoring | 3 | Paths, encoded cursors, malformed responses and authentication |
| admin | 5 | Scoped paths, input checks, unsafe writes, verification and replay |
| signature | 5 | Exact bytes, modified fields, key rotation, skew, duplicates and malformed signed envelopes |
| receiver | 5 | Delayed commit, duplicates, errors and invalid configuration |
| workflow | 3 | Full method coverage, graph validation, filters, status and retry safety |
| **Total** | **60** | **0 failed, 0 skipped, 0 cancelled, 0 outstanding test failures** |

Final full run took approximately 5.28 seconds. Mock HTTP servers listened on dynamically assigned loopback ports and closed after each test. No external service was called by the test suite.

## Remaining integration requirements

1. Confirm the proposed ID and key grammars, token scopes, response limits, page fields, status codes, resource identifiers and the per-key batch result schema. Verify destination, replay and workflow version receipts against actual handlers. Confirm subscription filter and retry policy fields. [API_CONTRACT.md](./API_CONTRACT.md) records the assumptions.
2. Verify tenant-scoped authorization, atomic event and routing persistence, key retention, original receipt reuse, conflict behavior and batch deduplication with real storage. The SDK cannot supply these backend guarantees.
3. Verify backend ownership challenges, SSRF controls, signing, fresh per-attempt timestamps, durable delivery scheduling, attempt history, dead-letter recovery, audit, manual replay and workflow evaluation. No backend code was available to establish which capabilities already exist.
4. Validate production transaction behavior with competing consumers and crash recovery. Use at-least-once attempts, bounded retries and durable business deduplication. In-memory SDK timers end with the process. An outage may exhaust the delivery budget.

## Direct use

Place the following in an application `.mjs` file next to the SDK folder. Configure the HTTPS origin and producer credential in the application environment. The example is a one-off publication. For recoverable use, store the event and key before sending.

```js
import { Webhook, generateIdempotencyKey } from './hookbridge-sdk/hookbridge.mjs';

const client = new Webhook({
  baseURL: process.env.HOOKBRIDGE_URL,
  apiKey: process.env.HOOKBRIDGE_API_KEY,
});
const receipt = await client.publish('payment.succeeded.v1',
  { orderId: 'ORD101', paymentId: 'PAY501' },
  { idempotencyKey: generateIdempotencyKey(), correlationId: 'checkout-ORD101' });
console.log(receipt.eventId);
```

The [integration guide](./README.md) covers durable producer and consumer patterns, administration and workflows. The [architecture diagrams](./ARCHITECTURE.md) trace normal, failed and lost acknowledgements.
