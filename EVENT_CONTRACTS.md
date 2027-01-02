# Ledgerly event contracts

The backend accepts SDK publications and owns routing, attempts, deadlines and replay. The testing app owns two domain events. Both use an envelope with event, data, correlationId and causationId. Deliveries add eventId. Each new publication receives a separate SDK-generated UUID key, persisted before sending. SQLite enforces one publication per event name and order in each service. Keys must remain bound to the same project, credential scope and body throughout recovery.

## order.completed.v1

Order emits a completion when a positive-balance order transitions from PROCESSING to COMPLETED. Zero-value orders stay local. A new UUID identifies the workflow. The root has null causationId. Invoice receives signed deliveries at POST /webhooks/orders or POST /webhooks/invoices and creates a draft on first delivery.

The strict data schema is completedOrder in shared/bridge.ts, derived from shared/model.ts. Registration exports its JSON Schema. All fields below are required. IDs and version are positive safe integers. Monetary values are nonnegative integer minor units up to 10¹², with a positive order total.

| Field | Type and constraints |
| --- | --- |
| id, customerId, version | Order ID, customer reference and version |
| customer | id matching customerId, name, email, phone, address, createdAt and updatedAt at completion |
| number, notes | Order number of 1–100 characters and notes up to 1000 |
| status, currency | COMPLETED and one of USD, EUR, GBP, INR |
| createdAt, updatedAt | UTC ISO datetime strings |
| subtotal, discount, tax, total | Recomputed with the same per-line rounding as REST |
| items | 1–100 strict objects with id, orderId equal to parent id, name (1–100), description (0–250), quantity (1–100000), unitPrice, discount, taxRate (integer basis points 0–10000) and lineTotal |

Customer contact details travel through HookBridge and are stored in both databases. Restrict access and retention. Existing strict schemas for this test event must allow the required customer object.

## invoice.generated.v1

Invoice emits proof that the automatic draft was generated for a matching completion. A later cancellation does not erase that historical fact. The draft transaction writes the publication after a verified snapshot is available. A prior order with no corresponding event never creates a monitored pair. The data object has exactly invoiceId and orderId (positive integers), total (positive integer minor units up to 10¹²) and currency (same enum). Invoice reuses the completion correlationId and records the original HookBridge eventId as causationId.

HookBridge workflow monitoring observes this terminal event. There is no additional application subscriber or consumer ACK. The two-step workflow starts at order completion, then expects invoice generation by the operator-configured deadline. Missing or late generation can be legitimate. No workflow action issues an invoice, changes its deadline or charges a customer.

## Delivery contract

Only a valid 202 accepted receipt with eventId marks either publication accepted. Client HTTP success reflects the local transaction. For delivery, the SDK authenticates HMAC-SHA256 over timestamp, dot, delivery ID, dot and raw JSON bytes. It uses X-HookBridge-Timestamp, X-HookBridge-Delivery-Id and X-HookBridge-Signature with the default ±300 second tolerance. Express reads at most 256 KiB without inflation before global JSON parsing. SDK authentication failures return 401, malformed signed envelopes 400 and callback failures 503. The callback cannot classify permanent domain errors separately. Investigate persistent failures and stop retries through backend administration as appropriate.

An insert into completed_orders under BEGIN IMMEDIATE owns the event ID and order ID. A matching committed duplicate returns normally. Inconsistent reuse fails. A new snapshot commits before 204. The real backend must sign each attempt, retain event identity and enforce publishing scope. Delivery is at least once under the assumed contract, with no exactly-once transport guarantee.

## Sequences

### Publication and delivery
```mermaid
sequenceDiagram
 Order->>Order: Commit completion and keyed publication
 Order->>HookBridge: SDK publish
 HookBridge-->>Order: 202 accepted with event ID
 HookBridge->>Invoice: Signed completion
 Invoice->>Invoice: Verify and commit snapshot
 Invoice-->>HookBridge: 204
```

### Lost ingestion acknowledgement
```mermaid
sequenceDiagram
 Order->>HookBridge: Key K and body B
 HookBridge--xOrder: Accepted receipt lost
 Order->>HookBridge: SDK retries K and B
 HookBridge-->>Order: Original receipt if retained
```

### Lost consumer acknowledgement
```mermaid
sequenceDiagram
 HookBridge->>Invoice: Event E delivery D
 Invoice->>Invoice: Commit E
 Invoice--xHookBridge: 204 lost
 HookBridge->>Invoice: Fresh signature for E and D
 Invoice-->>HookBridge: 204 for committed E
```

### Concurrent duplicates
```mermaid
sequenceDiagram
 HookBridge->>Invoice: First E
 HookBridge->>Invoice: Concurrent E
 Invoice->>SQLite: Insert E and commit
 SQLite-->>Invoice: Second insert conflicts on E
 Invoice-->>HookBridge: 204 for each matching request
```

### Consumer failure
```mermaid
sequenceDiagram
 HookBridge->>Invoice: Signed E
 Invoice->>Invoice: Roll back transaction
 Invoice-->>HookBridge: 503
 HookBridge->>Invoice: Scheduled retransmission
 Invoice->>Invoice: Commit E after recovery
 Invoice-->>HookBridge: 204
```

### Manual replay
```mermaid
sequenceDiagram
 Admin->>HookBridge: SDK replay D with reason and key
 HookBridge-->>Admin: 202 same E and new D2
 HookBridge->>Invoice: Signed E with D2
 Invoice->>Invoice: Check committed E
 Invoice-->>HookBridge: 204 without repeating changes
```

### Complete business workflow
```mermaid
sequenceDiagram
 Client->>Gateway: Create customer and order, confirm, process, complete
 Gateway->>Order: Client API requests
 Order->>HookBridge: order.completed.v1
 HookBridge-->>Order: Accepted E
 HookBridge->>Invoice: Signed E with correlation C
 Invoice->>Invoice: Commit receipt, draft, lines, history and publication
 Invoice-->>HookBridge: 204 after commit
 Invoice->>HookBridge: invoice.generated.v1 with C caused by E
 HookBridge-->>Invoice: Accepted
 Admin->>HookBridge: Inspect instance for C
 Client->>Gateway: Issue, download PDF, record full payment
 Gateway->>Invoice: Existing local actions
```

## Failure and verification matrix

Numbers follow the implementation brief. Automated cases refer to tests/hookbridge.test.mjs unless otherwise indicated. Manual checks require an isolated backend project.

| Cases | Recovery and verification |
| --- | --- |
| 1–4 | Network errors, timeout or missing receipts may leave unknown rows. SDK retries the same bytes and key, then stops. Lost receipt, busy and exhausted retry tests exercise socket loss and 503. SDK transport tests cover timeouts. Manually disconnect the backend and recover by row ID after restoration. |
| 5–6 | Missing enabled credentials or unsafe HTTP fail initialization. A 401 records failure. Configuration and reject tests cover these. Fix credentials in the same scope. |
| 7–9 | Strict event names, schema and calculated totals. Bad signed domain data returns 503. SDK rejects oversized outbound data, preserving the failed row. Test signed validation and SDK publish/receiver limits. Inspect incompatible records before recovery. |
| 10–11 | Identical repeats require atomic backend key binding. Lost receipt test simulates this. SDK transport tests cover conflicts. A 409 needs reconciliation, never a replacement key to bypass it. |
| 12 | Offline Invoice leaves delivery pending under backend policy. Stop Invoice, inspect attempts, restart and check eventual acknowledgement manually. |
| 13–18 | Wrong key, changed bytes and stale timestamps fail authentication. Matching repeated or concurrent requests commit once. Signed validation and concurrent workflow tests include rotation and replay. |
| 19–21 | Transaction failure or precommit crash leaves no snapshot. Postcommit crash can lose a 204. Late delivery test forces rollback and repeats a committed request. This models lost ACKs without killing a process. |
| 22–24 | Restart drains pending rows. Interrupted writes marked unknown require keyed recovery. Pending completion test suppresses drain and injects a receipt write failure. Downstream failure test reopens Invoice and retries only its publication. |
| 25 | Replay test uses mock admin acceptance, then a signed new delivery after restart. Use README commands to verify actual replay. |
| 26–27 | Setup checkpoints each operation and stops for external verification. Admin test checks pause and resume. Manually interrupt a write and reconcile pending state. Check invalid URLs before registering. Real DNS, TLS, ownership and SSRF checks belong to HookBridge. |
| 28 | Unexpected receipt shape leaves outcome unknown. Malformed mock response test covers recovery. Reconcile API mismatches before resuming setup. |
| 29 | Webhooks bypass the client gateway. A changed byte fails the signature test. Verify HTTPS ingress preserves headers and raw body in deployment. |
| 30 | Set a short deadline in an isolated project and delay delivery to Invoice. Inspect workflow instances. Only the backend evaluates expiry. |
