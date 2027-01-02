# How an order reaches Invoice through HookBridge

**Complete order** triggers a signed webhook for a positive balance. Invoice automatically generates a draft on delivery. A person can adjust the due date when issuing the invoice.

HookBridge is off by default. Set `HOOKBRIDGE_ENABLED=true` in both services and follow the [setup instructions](README.md#running-with-hookbridge) to use a configured backend. To follow the code without credentials, run the [local test](#try-it-locally).

## Before and after

| Operation | With HookBridge disabled | With HookBridge enabled |
| --- | --- | --- |
| Complete an order | Order saves the status and history. | Order also saves a publication in the same transaction. After commit, the SDK sends it to HookBridge. |
| Prepare invoice data | No new delivery. | Invoice verifies and stores the order and customer together. |
| Generate a draft | Only previously delivered complete snapshots qualify for manual recovery. | The receiver generates the draft automatically. |
| Track generation | The draft appears in Invoice history. | Once both the draft and completion event exist, Invoice publishes a second event for workflow monitoring. |
| Issue, download or pay | Invoice handles these actions locally. | Unchanged. |

The independent gateway still routes client requests. HookBridge sends signed deliveries directly to Invoice through its configured HTTPS ingress. The gateway has no event storage or retry responsibilities.

## Follow order 42

The IDs below illustrate a successful run. The arrows show the usual order of events. A draft can also arrive before the webhook.

```mermaid
sequenceDiagram
    actor User
    participant G as API gateway
    participant O as Order (4001)
    participant H as HookBridge
    participant I as Invoice (4002)
    User->>G: Complete order 42
    G->>O: POST /api/v1/orders/42/complete
    O->>O: Commit status, history and publication
    O-->>G: Order completed locally
    G-->>User: Show completed order
    O->>H: SDK publishes order.completed.v1
    H-->>O: 202 accepted, event ID E1
    H->>I: Signed POST /webhooks/orders
    I->>I: Verify and commit snapshot, draft, history and publication
    I-->>H: 204 processed
    User->>G: Check for linked invoice
    G->>I: GET /api/v1/invoices/by-order/42
    I-->>G: 200 with draft once available
    G-->>User: Show invoice draft
    I->>H: SDK publishes invoice.generated.v1 caused by E1
    H-->>I: 202 accepted, event ID E2
```

### 1. Where the SDK enters the application

[Order startup](services/order/app.ts#L19) and [Invoice startup](services/invoice/app.ts#L19) each call [events()](shared/bridge.ts#L28). That function connects the existing order validator and amount calculations to [bridge()](integration/runtime.mjs#L53). Each enabled service creates one reusable SDK client with its own API key.

[The runtime](integration/runtime.mjs#L3) imports `Webhook`, `WebhookAdmin`, `generateIdempotencyKey` and the [receiver](../hookbridge-sdk/receiver.mjs) middleware from [the local SDK](../hookbridge-sdk/hookbridge.mjs). The `hooks` object in the service files contains application functions that use this SDK.

### 2. Order commits before publishing

In [OrderService.transition()](services/order/services/order.service.ts#L84), these calls sit on opposite sides of the SQLite commit.

| Call | What happens |
| --- | --- |
| `this.hooks?.complete(order)` | Inside the transaction, [complete()](integration/runtime.mjs#L69) skips zero totals, includes customer contact details and validates the order. [queue()](integration/runtime.mjs#L58) inserts the event, payload, correlation ID and SDK-generated key into the Order database. A failed insert rolls back completion. |
| `void this.hooks?.flush()` | After commit, [flush()](integration/runtime.mjs#L213) starts sending pending rows. [publish()](integration/runtime.mjs#L175) calls `sdk.publish()` with the saved key and metadata. The client request can finish without waiting for the network. |

For order 42, assume the correlation ID is C1. HookBridge returns event ID E1. Order stores E1 on the publication row. **HTTP 202 confirms ingestion only.** It says nothing about whether Invoice has received the order.

### 3. Invoice verifies and stores the delivery

[Invoice mounts the receiver](services/invoice/app.ts#L27) before [the global JSON parser](shared/http.ts#L23). [mount()](integration/runtime.mjs#L103) uses Express raw bytes so the SDK can verify the original signature and timestamp.

The SDK calls `processOnce()` after verification. Invoice checks the event name, metadata, order fields and recalculated totals. It inserts the snapshot into `completed_orders` under a SQLite write lock. The unique event ID protects against concurrent deliveries and manual replay. The order ID also has to be unique.

The SDK returns **204 after commit** or for an identical committed duplicate. An invalid signature returns 401. A callback failure returns 503, including permanent business validation errors. The backend owns delivery retries.

### 4. Invoice creates a draft on delivery

InvoiceService.createDraft copies the verified order, customer and current business settings into a draft due in 30 days. The browser checks the invoice by order ID. An unsuccessful lookup does not create another invoice.

The draft and second event commit with the receipt before the receiver acknowledges delivery.


The second publication carries invoice ID, order ID, total and currency. It keeps C1, sets `causationId` to E1 and gets a new idempotency key. The backend can now observe both workflow steps. The workflow ends at generation. Payment remains a separate manual action.

## What changed in the files

| Files | Change |
| --- | --- |
| [runtime.mjs](integration/runtime.mjs), [runtime.d.mts](integration/runtime.d.mts), [bridge.ts](shared/bridge.ts) | Added the JavaScript SDK integration, TypeScript declarations and shared validation. |
| [Order service](services/order/services/order.service.ts), [Invoice service](services/invoice/services/invoice.service.ts) | Connected completion, snapshot lookup, automatic draft creation and post-commit publishing. |
| [Order app](services/order/app.ts), [Invoice app](services/invoice/app.ts), [Order server](services/order/server.ts), [Invoice server](services/invoice/server.ts), [shared HTTP](shared/http.ts) | Connected service startup, raw webhook parsing, pending publication recovery and shutdown. |
| [Order migration](services/order/migrations/schema.ts), [Invoice migration](services/invoice/migrations/schema.ts) | Added a publications table in each database and completed_orders in Invoice. |
| [Order environment](services/order/.env.example), [Invoice environment](services/invoice/.env.example), [operator environment](scripts/.env.example), [.gitignore](.gitignore) | Separated producer credentials, destination signing secrets and administration credentials. Ignored local secrets and setup state. |
| [package.json](package.json), [operator script](scripts/hookbridge.mjs) | Added the internal module mapping and commands for registration, subscriptions, workflow setup, monitoring and replay. |
| [Integration tests](tests/hookbridge.test.mjs), [test gateway](tests/gateway.ts), [browser test](tests/browser.ts) | Added signed delivery and recovery tests and aligned the browser harness with the existing UI routes. |
| [README](README.md), [architecture](ARCHITECTURE.md), [database notes](docs/DATABASE.md), [event contracts](EVENT_CONTRACTS.md), [report](HOOKBRIDGE_REPORT.md) | Documented setup, design, storage, failure scenarios and verification results. |

The order page checks GET /api/v1/invoices/by-order/:id for the generated invoice. The manual invoice form is available for older complete snapshots that lack a draft.

## Trace a failure

Run these read-only queries from the testing application directory if you use the default database paths. Use the actual order ID from your run.

```sh
sqlite3 orders.db 'SELECT id, status, eventId, correlationId, failure FROM publications WHERE orderId=42'
sqlite3 invoices.db 'SELECT orderId, eventId, correlationId, processedAt FROM completed_orders WHERE orderId=42'
sqlite3 invoices.db 'SELECT id, status, eventId, correlationId, causationId, failure FROM publications WHERE orderId=42'
```

The first two rows should share E1. The last row should reference E1 through causationId. All three share C1. The integer publication id is local to each database.

| Observation | Next check |
| --- | --- |
| Publication is pending | Enabled startup drains pending rows. Check service logs for storage errors. |
| Publication is unknown or failed | Check the error and backend records. After resolving the cause, use [recovery by local row ID](README.md#inspect-and-recover). Recovery reuses the saved key and payload. |
| Order publication accepted, no Invoice snapshot | Inspect delivery attempts, destination verification and signature failures. |
| Snapshot exists, no Invoice publication | Check whether the snapshot predates automatic generation. |
| Both events accepted | Inspect the backend workflow instance using the correlation ID for the final workflow result. |

## Try it locally

From the testing application directory, run the following command with dependencies installed.

```sh
npm test -- tests/hookbridge.test.mjs
```

The tests use the real SDK, temporary SQLite files, a test gateway and a loopback mock backend. They exercise signed delivery, duplicate requests, lost acknowledgements, replay and recovery. The external gateway, live backend, delivery workers and ownership verification still need an independent deployment test.
