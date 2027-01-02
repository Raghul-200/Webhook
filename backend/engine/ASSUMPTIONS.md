# Proposed v1 decisions for review

The [handover](../reference/HookBridge_Backend_Handover.md) is the supplied contract. These decisions resolve its open questions for this implementation. They still need agreement with the SDK and frontend owners before a production freeze. No newer SDK or prior backend was supplied for comparison.

## Section 5 and Section 9 response schemas and permissions

All success bodies are direct JSON. Generated IDs are UUIDs. Times are UTC ISO 8601, absent optional times are null, and lists use `{items,nextCursor}`. The opaque cursor is scoped to the resource, project and applied filters. Pages have 50 rows in insertion order, with null at the end. Authorization is checked independently of cursors. The project path prefix `P` means `/v1/projects/{projectId}`.

| Method and path | Scope | Success and fields |
|---|---|---|
| POST /v1/events | events:publish | 202 eventId, status accepted |
| POST /v1/events/batch | events:publish | 200 results in input order with idempotencyKey and receipt or status rejected, httpStatus, error |
| GET /v1/events/{eventId} | events:read | 200 eventId, status accepted, routingStatus routed, createdAt |
| GET /v1/deliveries?eventId=…&cursor=… | deliveries:read | 200 list of deliveryId, eventId, destinationId, status, attemptCount, nextRetryAt, replayOf |
| GET /v1/deliveries/{deliveryId}/attempts?cursor=… | deliveries:read | 200 list of attemptId, attemptNumber, startedAt, endedAt, durationMs, httpStatus, outcome, errorCategory, nextRetryAt |
| GET /v1/health/live | public | 200 status ok |
| POST P/event-types | catalog:write | 201 eventTypeId, name |
| POST P/destinations | destinations:write | 201 destinationId, status pending |
| POST P/destinations/{destinationId}/verify | destinations:write | 202 destinationId, status pending, challenge containing challengeId and method |
| POST P/subscriptions | subscriptions:write | 201 subscriptionId, status active |
| POST /v1/deliveries/{deliveryId}/replay | deliveries:replay | 202 eventId, new deliveryId, status queued |
| POST P/workflows | workflows:write | 201 workflowId, status draft |
| POST P/workflows/{workflowId}/publish | workflows:write | 200 workflowId, versionId, status published |
| GET P/workflows?cursor=… | workflows:read | 200 list of workflowId, versionId, name, trigger, steps, dependencies, status, publishedAt |
| GET P/workflow-instances?correlationId=…&status=…&cursor=… | workflows:read | 200 list of instance views |
| GET P/workflow-instances/{instanceId} | workflows:read | 200 instanceId, versionId, correlationId, startedAt, status, steps |

Only eventId is required among query fields. Unknown fields, duplicate query parameters and invalid paths are rejected. Missing resources and foreign IDs yield 404. Invalid or revoked tokens yield 401. A missing scope or a producer mismatch yields 403. Errors use `{"error":{"code":"…","message":"…"}}`. Database failures yield a generic 503. Deployment-specific inbound quotas and 429 responses belong at the proxy.

- A project is the isolation boundary. A principal must have a membership and a live credential for that project. Services are project-local. Reads are project-wide for authorized readers. Producer tokens default to publish and both read scopes. Management tokens default to both read scopes, replay and all project scopes above. Both can be narrowed. Only the registered producer service can publish a type. A local trusted operator manages users, membership, services, key lifecycle and reconciliation.
- API keys have 32 random bytes and are stored as SHA-256 digests. Signing secrets are independent 32-random-byte base64url strings encrypted with AES-256-GCM under an external master key, random IV and project/destination associated data. Operator staging and activation support dual-secret receiver rotation.
- Single and batch publication share a namespace per project and producer service. Replay has a separate project-wide namespace. Keys are 1–256 visible ASCII characters without whitespace and retained indefinitely. Fingerprints use SHA-256 over recursively key-sorted JSON with array order preserved, JavaScript number semantics, and omitted causation normalized to null. Replay binds the source ID and reason (1–1024 characters). A successful repeat returns the stored receipt. Invalid requests leave no key binding.
- PostgreSQL transactions use a transaction-scoped advisory lock per idempotency namespace/key before receipt lookup. Unique receipt and initial-delivery constraints reinforce the operation; workers claim jobs with `FOR UPDATE SKIP LOCKED`. The delivery rows are the transactional outbox. Routing completes during ingestion, including the zero-match case. Batch structure, missing/invalid keys, duplicate keys or size errors reject the request. Each of 1–100 keyed items gets a savepoint for domain failures. A database failure aborts the whole transaction.
- JSON requests are UTF-8, uncompressed and at most 262144 bytes. The serialized delivery envelope must also fit the SDK limit, so adding metadata can cause a 413 near that boundary. JSON canonicalization has a depth limit of 64. Metadata strings are nonblank up to 256 characters. Correlation may be omitted and causation may be null.
- The event catalog accepts a bounded JSON Schema draft-07 subset compiled by Ajv. Supported keywords are `type`, `properties`, `required`, boolean `additionalProperties`, a single schema for `items`, `enum` (up to 100 entries), `const`, `minLength`, `maxLength`, `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minItems`, `maxItems`, `minProperties`, `maxProperties`, `title`, `description` and `$schema`. Schemas are limited to 16,384 canonical JS string units and 12 nested schema levels. References, patterns, arbitrary executable expressions and unsupported keywords are rejected. Data must be an object. Schema mismatch gives 422.
- For uncertain unkeyed writes, `inspect` reports types, destination status and normalized URL digests, subscriptions, workflow versions and credential metadata. Names, normalized destination URLs and subscription pairs are unique within a project. Repeating workflow publication returns the frozen version. Repeating a pending verification returns its existing challenge.

## Section 5 ownership and egress

- Use an HMAC challenge at the destination URL. HTTPS is the default. Development supports explicitly approved private IP HTTP targets with the same proof and delivery requirements. Provision the active receiver secret first (otherwise 409). The worker posts `{type:"hookbridge.challenge",destinationId,challengeId,nonce}` with a fresh 32-byte random base64url nonce. Only HTTP 200 plus `X-HookBridge-Proof` containing the 64-character hex HMAC-SHA256 of `verify.{challengeId}.{nonce}` using the UTF-8 signing secret succeeds. Proof comparison is constant time. A 202 receipt means pending only.
- Challenges expire in five minutes. A stale claim can be reclaimed with a new nonce. A failed response or expiry sets failed. The operator reads state through `inspect` and may request another challenge. Already verified destinations return 409 on a new verification request. Subscriptions require verified ownership. Delivery claims and replay check verification again.
- HTTPS receivers require [explicit host and port approval](../../SERVICE_TARGETS.md). No credentials, fragments, redirects or proxy forwarding. DNS targets resolve A and AAAA again on each attempt, reject mixed or nonpublic answers, and pin a validated address on a fresh connection with the original Host, SNI and certificate check. Approved literal IPs bypass resolution and use TLS IP identity checks without SNI. Response headers are bounded to 8 KiB and bodies discarded. Timeout is 1–30000 ms, default 5000, covering resolution and transport. API ingestion, delivery timeout and signature freshness are independent.
- The address policy conservatively excludes special-use ranges, including transition mechanisms. Review the [OWASP SSRF guidance](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html) and the IANA [IPv4](https://www.iana.org/assignments/iana-ipv4-special-registry/iana-ipv4-special-registry.xhtml) and [IPv6](https://www.iana.org/assignments/iana-ipv6-special-registry/iana-ipv6-special-registry.xhtml) registries when updating network policy. Network-level egress restrictions remain a deployment responsibility.

## Sections 5 and 6 filters, retries and replay

```json
{
  "filter": {"region":"IN","paid":true},
  "retryPolicy": {"maxAttempts":5,"baseMs":1000,"capMs":60000}
}
```

- One subscription per project, type and destination. Filter is an AND of up to 32 exact, top-level own data fields with nonblank names up to 128 characters. Values are scalar JSON or null. Absent differs from null. No coercion, paths, regex, scripts or nested operators. Omitted or empty matches all.
- The example gives retry defaults. Fields are optional integers, with maxAttempts 1–20 including the first send, baseMs 100–60000 and capMs between baseMs and 3600000. Extra fields are invalid. Each delivery snapshots the subscription policy. Replay preserves that policy, event ID and bytes and records the original delivery, operator key ID and reason. Replay may be requested in any state.
- A delivery moves from queued to in_flight, then delivered, retry_scheduled or dead_letter. A claim creates its attempt before I/O. Its unique attempt ID fences completion and expires after the configured timeout plus 15 seconds. Recovery finalizes an abandoned attempt as lease_expired and applies the same retry budget. Terminal attempt rows are immutable. An expired attempt's duration measures time until recovery because actual ACK latency is unknown.
- Only 204 acknowledges. Other 2xx, 408, 429, 5xx, timeout and network failures retry. Other HTTP statuses including redirects, egress blocks and configuration failures are terminal. Full jitter samples below `min(capMs,baseMs * 2^(attemptNumber-1))` with a one-millisecond scheduling floor. Retry-After seconds or HTTP dates impose a minimum. Delays over 24 hours dead-letter for operator review. Exhaustion also dead-letters.
- The raw UTF-8 BLOB is serialized once per event and reused unchanged. Each send signs the timestamp in Unix seconds, a dot, the delivery ID, a dot, and the bytes. Automatic retries preserve delivery identity and recalculate the timestamp. Two attempts within a second can have identical timestamps. Receiver tolerance defaults to 300 seconds and accepts 1–900. A fresh valid signature can still be a duplicate.

## Section 7 workflow semantics

- A workflow observes business events. It executes no steps. Producer names must equal the project's registered service IDs for the named event. A definition has a unique name, 1–100 steps, unique keys and unique event names, and at most 500 distinct edges. Edges are `[prerequisite,dependent]` and default to empty. The trigger is an existing root step event. Unknown references, self-links and cycles fail validation. Steps are stored in topological order.
- Publication freezes one immutable version per definition. A changed workflow needs a new name. Only events accepted after publication are eligible. Delivery ACKs and manual replays cannot create observations.
- Each project, version and correlation ID has at most one instance. Missing correlation skips monitoring. The first matching business event for each step wins and records its event ID, causation ID and server acceptance time. Causation is evidence for inspection. It need not equal a predecessor's event ID and is never followed into another project. Correlation IDs must be unique per business run.
- Observations may precede the trigger. They are retained until it arrives. Unmet dependencies produce a blocked observation which becomes observed when its prerequisites have completed. The trigger starts the instance. Positive deadlines are milliseconds from that trigger, up to 365 days. Zero disables the deadline. Late status uses event acceptance time, independent of when a blocked dependency clears.
- Steps expose key, event, eventId, causationId, observedAt, deadlineAt, late and status (waiting, overdue, blocked or observed). Instances are running, overdue, completed or completed_late. Late arrivals are retained. The worker checks persisted next deadlines every 500 ms, up to 100 due instances per sweep. Reads reflect the last committed state, so updates can lag while workers are offline. Restart catches up.

## Section 9 SDK gaps

The Section 11 reference remains unchanged. No public API incompatibility was found in the tested v1 methods. These limitations still require SDK owner review.

1. The SDK accepts arbitrary successful JSON or null for 204. The API emits the explicit shapes above. The delivery worker independently requires 204.
2. Caller cancellation and bounded SDK response reads are absent. Server-side body and egress limits cover separate boundaries.
3. The error type lacks structured `outcomeUnknown`, `code` and `attempts` and the transport does not parse non-2xx error bodies. Preserve caller keys across uncertain responses and reconcile unkeyed writes.
4. Strict JSON serializability checks are absent before SDK serialization. The backend validates only bytes received. It cannot recover omitted properties, transformed values or lost number precision.
5. Comprehensive DAG and metadata validation is server-side. Receiver-side metadata validation remains limited.
6. The SDK lacks startup secret validation. Validate receiver secrets during provisioning and startup. The backend derives generated secrets and checks master key length on worker startup.
7. Header case is not normalized for arbitrary input to `verifyWebhook`. Use lowercase Node request header keys.
8. Redirect failures may become retryable network errors for safe SDK calls. Expose a stable API origin directly. Worker redirects are never followed.
9. The newer generated SDK, production response schemas, filter grammar, retry policy, challenge, workflow choices and scope catalog remain unconfirmed by other owners. The tests exercise the supplied reference only.
