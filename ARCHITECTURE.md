# HookBridge SDK architecture

## Boundaries

All production code lives in `hookbridge.mjs`. The module has seven named exports. Importing the module and constructing clients are offline operations. The consuming process owns its HTTP listener, application lifecycle, storage and credentials.

| Layer | Owns |
| --- | --- |
| Public `Webhook` | Producer validation, per-operation keys, batch result matching and monitoring calls |
| Public `WebhookAdmin` | Project paths, management validation, manual replay and workflow definitions and reads |
| Public `WebhookError` | Redacted network, protocol, authentication and payload diagnostics |
| Four exported functions | UUID generation, boolean signature check, verified envelope extraction and middleware creation |
| Private transport | Credentials, origin, request snapshots, HTTP, limits, attempt deadlines, retries and response contracts |
| Private validators | JSON representation, URL and identifier checks, signing config, freshness and workflow graph checks |
| Producer application | Secure keys, business transaction, durable publication record, reconciliation and crash recovery |
| HookBridge backend | Tenant authorization, schema validation, event storage and outbox, routing, subscriptions, signing, delivery attempts, recovery, audit and workflow monitoring |
| Consumer application | Raw body capture, durable claim and business transaction, subsequent events and external effects |

The test API gateway is independent. There is no SDK listener, delivery queue, database or workflow engine. A single source file keeps relative imports portable. Private helpers centralize behavior while endpoint methods declare the accepted status and shape.

## Producer to backend

```mermaid
sequenceDiagram
    participant App as Producer
    participant DB as Producer outbox
    participant SDK as Webhook
    participant API as HookBridge
    participant Store as Backend storage
    App->>DB: Commit business change, event and stable key
    App->>SDK: publish(event, data, options)
    SDK->>SDK: Validate, snapshot JSON and key
    SDK->>API: POST /v1/events with key
    API->>Store: Commit event, receipt and routing work atomically
    Store-->>API: Durable receipt
    alt Receipt arrives
        API-->>SDK: 202 accepted with eventId
    else Receipt lost
        API--xSDK: Response lost
        SDK->>SDK: Abort on deadline or detect disconnect
        SDK->>SDK: Check safety and budget, await jittered delay
        SDK->>API: Repeat identical body and key
        API->>Store: Find committed receipt for same tenant and content
        Store-->>API: Original receipt
        API-->>SDK: 202 accepted with same eventId
    end
    SDK->>SDK: Validate status and receipt
    SDK-->>App: Resolve ingestion promise
    App->>DB: Mark publication accepted
```

This recovery path assumes retries remain and the server honors atomic idempotency. A timeout aborts local I/O. Remote commit is still possible. When recovery fails, an uncertain outcome must keep the original key and request available for reconciliation. The backend needs a retention window covering producer downtime and replay of stored publications.

For batches the unit of deduplication is the item. A complete set of keyed results resolves the call even with rejections. Unexpected, missing or repeated keys prevent reliable reconciliation. The SDK then rejects with an uncertain acknowledgement error. It never reconstructs and resends a subset automatically.

## Transport execution and error flow

1. The public method validates caller data and builds a fixed path using restricted IDs. URLSearchParams encodes filters. The private transport checks origin equality and uses manual redirect handling. Payload validation rejects values that JSON would silently omit or replace. It measures the actual serialized UTF-8 body before sending.
2. Each logical call retains its own headers, serialized string, key, budget and uncertainty flag. A fresh AbortController and timeout cover fetch and body consumption on every attempt. The caller's publication signal can abort that controller or the promise-based retry sleep.
3. HTTP failures are classified from status and Retry-After. The SDK discards untrusted error bodies. It reads successful JSON streams up to 1 MiB, decodes strict UTF-8 and checks the operation contract. Empty 204 is accepted for liveness. Receipt validation is stronger than a generic 2xx check.
4. A valid result returns immediately. A mismatched success status, invalid JSON or inconsistent result stops automatic retries. The SDK marks uncertain writes and preserves uncertainty across later failed attempts. A response stream interrupted by a disconnect or deadline is a transport failure.
5. A finally block clears the timer, removes the abort listener and cancels unused bodies. The transport sleeps only when the operation is safe, the failure transient, the budget positive and server delay within bounds. A cancelled sleep terminates the logical request.

```mermaid
flowchart TD
    A[Validated request snapshot] --> B[Send with fresh deadline]
    B --> C{Valid success?}
    C -->|Yes| D[Resolve and stop]
    C -->|No| E{Failure type}
    E -->|Cancellation| F[Stop with REQUEST_CANCELLED]
    E -->|Invalid success| G[Stop with protocol error]
    E -->|HTTP or I/O| H{Safe, transient, budget left?}
    H -->|No| I[Throw last category and attempts]
    H -->|Yes| J{Retry-After over 60 s?}
    J -->|Yes| I
    J -->|No| K[Await larger of full jitter and server delay]
    K -->|Cancelled| F
    K -->|Elapsed| B
```

The first generated delay ranges from 0 to 500 ms, doubling the ceiling on each retry up to 10000 ms. Jitter reduces synchronized retries across services. Each call has a bounded attempt count, with no process-wide concurrency limit. Applications should bound fan-out according to their service capacity. The caller can set a shorter overall deadline for single publication using `AbortSignal.timeout`.

Local validation uses TypeError. Transport and protocol errors carry safe field names and limited cause codes. No raw errors, credentials, response bodies or caller abort reasons are copied into SDK diagnostics. HTTP 401, 403 and keyed 409 have specific categories. A terminal 503 can remain retryable in principle. A mutation without an idempotency contract is unsafe even after a timeout.

## Backend to consumer

```mermaid
sequenceDiagram
    participant B as HookBridge worker
    participant H as Express raw parser and SDK
    participant App as processOnce
    participant DB as Consumer database
    B->>H: Signed event bytes, timestamp and delivery ID
    H->>H: Check header uniqueness, size, MAC and clock
    alt Authentication or freshness failure
        H-->>B: 401
    else Invalid signed JSON or envelope
        H-->>B: 400
    else Authenticated envelope
        H->>App: Await processOnce
        App->>DB: Claim event under unique constraint
        alt First processing
            App->>DB: Business change and outbox in same transaction
            DB-->>App: Commit
            App-->>H: Resolve
            H-->>B: 204
        else Already committed
            DB-->>App: Duplicate confirmed
            App-->>H: Resolve without another change
            H-->>B: 204
        else Temporary failure
            DB-->>App: Roll back
            App-->>H: Reject
            H-->>B: 503
        end
    end
```

A consumer may commit and lose the 204. On missing acknowledgement the backend records the attempt and evaluates its delivery retry policy. A retry uses the same event ID and delivery ID, a new attempt ID and freshly signed timestamp. A concurrent duplicate must wait for the competing transaction's outcome. If that transaction rolls back, a later claim must be possible. A process-local cache cannot guarantee these properties across restarts or replicas.

### Authentication and replay prevention

- Parse the three case-insensitive headers unambiguously. Reject arrays, duplicate names, joined values and malformed field grammars. The raw parser must preserve bytes and reject compressed bodies. A 256 KiB input bound limits work.
- Convert 64 hex characters to 32 bytes. For every configured secret compute HMAC-SHA256 over the UTF-8 timestamp and delivery ID separated and terminated by dots, followed by the unmodified buffer. Compare equal lengths with timingSafeEqual and combine results without stopping at the first matching key.
- Require absolute clock skew within the tolerance before decoding JSON. Authentication binds the timestamp and delivery ID to the bytes. Changing any of them invalidates the signature. Check the signed envelope before business code can run.
- An unchanged valid message may arrive multiple times during the time window. The receiver relies on durable consumer deduplication even for a fresh signature. The SDK cannot inspect transaction state. It trusts the callback to resolve only after commit.
- A legitimate management replay creates a new delivery and fresh signature under the original event ID. It preserves attempt history. Deduplication keyed only on delivery ID would repeat business effects across manual replay.

An attempt timeout, backoff sleep and freshness window have independent clocks and purposes. Backend destination timeouts and workflow deadlines are also independent. None of the SDK's timers survives process termination.

## Monitoring and integration decisions

Monitoring requests return backend data, including extension fields and cursors. A live API may have unavailable dependencies. A consumer acknowledgement may precede downstream business steps. Neither provides evidence of completed workflows.

Draft validation checks step fields and dependency references, then uses Kahn's algorithm to detect cycles in linear time and space in the graph size. Trigger semantics, immutable version publication, correlation across services, missing steps and deadlines remain backend decisions. The SDK never derives completion from delivery status.

Before rollout, align the [wire contract](API_CONTRACT.md) with server handlers, including authentication scopes, atomic key retention, page shapes, replay semantics, signature test vectors, routing policies and workflow versions. Validate lost responses against real storage, concurrent consumers against a real unique constraint, and expired signing keys and clock skew in staging. Mock tests establish SDK behavior only.
