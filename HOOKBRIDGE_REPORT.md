> Historical report. For current webhook-only invoice generation see [the integration guide](HOOKBRIDGE_FLOW.md).

# Ledgerly HookBridge implementation report

## Scope and design

The workspace contains the Ledgerly Git repository and the sibling HookBridge SDK. Inspection covered the ESM package and server build, Express routers, controllers, models, validators and services, migrations, shared SQLite and HTTP helpers, seed path, service environment templates, Vite proxy, UI request helper, browser harness, Vitest tests and SDK source, contracts and tests. Neither the independent gateway nor a HookBridge backend was present. The configured gateway port 3000 and illustrative port 5000 did not answer local health probes. There was no configured backend URL to verify.

The two existing Express services are TypeScript. The integration runtime and operator CLI are JavaScript ESM. Small TypeScript connections retain the existing application and validation rules. The runtime imports ../../hookbridge-sdk/hookbridge.mjs directly. The internal #bridge mapping resolves the same file from source and compiled code. No SDK edits, packaging, publication, external SDK installation, dependencies, service ports, gateway code or frontend changes were required.

The UI continues through Vite 5173 and the independent gateway. Order 4001 owns customers, order state and history. Invoice 4002 owns generation, settings, issue, cancellation, payment, history and PDF. The app has no sign-in mechanism. Existing CORS, cross-site checks, rate limits and API contracts remain in place. External gateway authentication could not be inspected or tested.

Previously the sole backend interaction was a bounded GET of the order at manual invoice generation. Completion freezes order lines and amounts while contacts remain editable. The new asynchronous path supplies the immutable portion. Invoice fetches the latest contact synchronously, or the entire order when delivery is late or absent. This preserves manual due dates, eligibility, uniqueness and snapshot timing. Order must still be available at generation. Invoice issue and payment have no existing downstream service. Workflow monitoring therefore ends at generation.

See [contracts, seven sequence diagrams and 30 failure cases](EVENT_CONTRACTS.md), [database changes](docs/DATABASE.md) and [environment, startup, workflow, retry and replay instructions](README.md#running-with-hookbridge). Service logs correlate local row, event, delivery and workflow IDs without request bodies or credentials.

## File inventory

| Change | Paths |
| --- | --- |
| Added | integration/runtime.mjs, integration/runtime.d.mts, shared/bridge.ts |
| Added | scripts/hookbridge.mjs, scripts/.env.example |
| Added | tests/gateway.ts, tests/hookbridge.test.mjs |
| Added | EVENT_CONTRACTS.md, HOOKBRIDGE_REPORT.md |
| Updated | package.json, .gitignore, shared/http.ts |
| Updated in each of services/order and services/invoice | .env.example, app.ts, server.ts, migrations/schema.ts |
| Updated | services/order/services/order.service.ts, services/invoice/services/invoice.service.ts, services/invoice/services/orderClient.service.ts |
| Updated | tests/browser.ts, README.md, ARCHITECTURE.md, docs/DATABASE.md |

No files removed. The browser harness used obsolete /order-api and /invoice-api prefixes. It now routes the UI's /api/v1 paths and summary aliases through a test-only Express router. No business assertions were removed. Existing user database files were left untouched. Startup applies version 2, so back up both databases before deployment.

## Verification

Executed on Node 26.5.0 with installed dependencies. The following are final results, excluding repeated runs.

| Command | Result |
| --- | --- |
| npm test | 33 passed, 0 failed across 3 files. Includes 21 pre-existing tests and 12 new tests |
| npm run lint | Passed |
| npm run build | Type checks, server emit and Vite production build passed. Vite reported removable Zod annotation warnings |
| ORDER_DB=:memory: node dist/services/order/server.js --migrate | Passed |
| INVOICE_DB=:memory: node dist/services/invoice/server.js --migrate | Passed |
| CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run browser | Passed the existing isolated Chrome workflow, including PDF, payment and narrow screen check |
| node --test tests/*.test.mjs from the sibling SDK | 60 passed, 0 failed |
| git diff --check and git check-ignore on service and operator .env paths | Clean diff checks and ignored credentials |

Initial sandboxed runs could not bind HTTP listeners. The baseline passed 21/21 with loopback access. An intermediate setup test identified Zod's non-enumerable ~standard metadata. The SDK intentionally rejects non-JSON descriptors. The CLI now supplies plain JSON Schema and the registration regression test passes. No SDK defect required a change.

The new tests use actual SDK HTTP requests, Express middleware, HMAC signatures, temporary on-disk SQLite databases and reopens. Ingestion, key binding, management, monitoring and replay responses use ephemeral loopback mocks. Tests explicitly dispatch signed deliveries and simulate lost consumer acknowledgement by repeating a committed request. A destroyed ingestion response exercises an actual SDK retry. Suppressed drain and injected SQLite failures model crash boundaries. The browser test uses in-memory databases with standalone mode. No live backend subscription, gateway forwarding, real replay, production key permissions, durable remote storage, worker scheduling or deadline evaluation was verified.

## Deployment dependencies

Enable both services together for new workflows. Each process reuses one client and drains pending rows serially. A slow publish can delay later publications. Failed or unknown attempts require operator recovery. Retention, escalation and reconciliation remain operator responsibilities. The SDK currently lacks destination status lookup and configuration listing for event types, destinations and subscriptions. The operator must independently verify ownership before continuing setup. Backend enforcement is essential. The SDK's proposed wire contracts, durable idempotency retention, schema support, tenant isolation, HTTPS verification, signed delivery retries and workflow semantics require testing against the real implementation.
