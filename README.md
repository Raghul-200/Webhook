# Webhook Testing Application — Ledgerly MVC

A single-business workspace for customer records, orders, invoices and manual payment bookkeeping. React, React Router and Tailwind run in one Vite client. Two independent TypeScript and Express processes store data on local disk.

Ledgerly integrates the local HookBridge JavaScript SDK. Verified completion webhooks generate draft invoices automatically. See [event contracts and failure scenarios](EVENT_CONTRACTS.md) and the [integration report](HOOKBRIDGE_REPORT.md). Keep the SDK at `../hookbridge-sdk/hookbridge.mjs` even in standalone mode. The external gateway and HookBridge backend are separate deployments.

## Quick start

Use Node.js 24.12 or newer in the 24 LTS series, npm and a writable local directory. Run all commands from the project root. Enable HookBridge in both services before completing orders for new invoices. The UI needs the independent gateway described below. For a self-contained SDK exercise run `npm test -- tests/hookbridge.test.mjs`.

```sh
npm ci
npm run migrate
# Optional, only on empty databases with services stopped
npm run seed
npm run dev
```

Open http://127.0.0.1:5173. Without the seed, set your business name under Settings and add a customer. Create an order, confirm it, start processing and complete it. After webhook delivery, open and issue the generated draft, download the PDF or print the details page, then record the full amount after receiving payment. Cancelling any invoice permanently uses that order's invoice slot.

The seed writes fictional customers, orders and payments to the configured databases. It refuses to populate databases containing customers or invoices. To start clean after experimenting, stop the services and choose two fresh database paths.

## Processes and configuration

| Command         | Default                    | Configuration                        |
| --------------- | -------------------------- | ------------------------------------ |
| npm run order   | 127.0.0.1 port 4001        | services/order/.env                  |
| npm run invoice | 0.0.0.0 port 4002        | services/invoice/.env                |
| npm run web     | 127.0.0.1 port 5173        | frontend/.env                        |
| npm run dev     | all three processes        | same files                           |
| npm run migrate | initialize or upgrade both | each server also migrates at startup |

After installing dependencies at the root, you can also run `npm --prefix services/order run dev` and `npm --prefix services/invoice run dev` separately. Each service package offers `dev`, `migrate` and `start` scripts. Run the root build before using `start`. Both packages use the root lockfile and shared code.

Copy the respective .env.example files to .env for overrides. Shell variables take precedence. ORDER_DB and INVOICE_DB default to orders.db and invoices.db relative to the working directory. Parent directories must exist. Set ORDER_PORT and INVOICE_PORT independently. Start the API gateway separately with npm start in its directory before opening the UI. Vite proxies /api/v1/ to GATEWAY_URL (default http://127.0.0.1:3000) from frontend/.env. Use origin URLs without a trailing slash. ORIGIN controls direct browser CORS access in each service. The supplied UI uses same-origin proxy routes. Use Ctrl+C to stop a process or the combined launcher. SIGTERM and SIGINT close listeners and database handles.

## Checks

```sh
npm test
npm run lint
npm run build
# Optional Chromium workflow after build
npx playwright install chromium
npm run browser
```

Alternatively set CHROMIUM to an installed Chromium executable for the browser test. The tests use temporary databases or in-memory stores and ephemeral ports. The browser test serves the production bundle in an isolated test harness. Use npm run format for Prettier.

## Independent deployment

Run npm ci and npm run build in a build directory. Each backend deployment needs package.json, package-lock.json, integration/runtime.mjs, the sibling SDK directory, dist/shared and its own dist/services subdirectory. Run npm ci --omit=dev, supply environment variables, then run the appropriate command from that directory.

```sh
node dist/services/order/server.js
node dist/services/invoice/server.js
```

Keep node_modules in the working directory for the embedded PDF font. Pass --migrate to either entry point for migration only. Keep data outside replaceable build directories, on separate persistent paths. Configure a process supervisor to restart each service independently. For the static frontend, serve frontend/dist with index.html as the SPA fallback. Example Nginx locations inside a **private, loopback-only** server block with root pointing to that directory are below.

```nginx
location /api/v1/ { proxy_pass http://127.0.0.1:3000; }
location / { try_files $uri $uri/ /index.html; }
```

The app has no sign-in. Keep it local to a trusted machine. Before any network exposure, enforce authentication, authorization, CSRF protection and TLS at a trusted gateway covering both APIs and the UI. Keep direct backend ports private. Avoid serving the project root or database files. Public hosting and jurisdiction-specific tax compliance are outside this build.

See [architecture](ARCHITECTURE.md), [API examples](docs/API.md), [database notes](docs/DATABASE.md) and the [delivery report](REPORT.md).

## Running with HookBridge

Order and Invoice communicate through HookBridge only. Completing an order with a positive balance publishes the order and customer details. On the first verified delivery, Invoice commits the receipt, draft, history and invoice.generated.v1 publication together. The due date defaults to 30 days from draft creation in UTC. Issuing and recording payment remain manual. Existing invoices and historical receipts are unchanged.

The testing route keeps `order.completed.v1` but now requires `data.customer`. If the backend enforces the previous strict schema, update it before sending new events. Use fictional contacts for LAN testing. Events contain billing addresses, phone numbers and email addresses. Use HTTPS for real data. Old snapshots without customer details cannot produce new drafts and replaying the same payload cannot add missing data. Existing invoices remain available.

1. Install dependencies as above. Start your independent gateway and separately provision a HookBridge backend compatible with the sibling SDK's API_CONTRACT.md. There is no known backend port here. Do not point the SDK at the client gateway.
2. Copy each service's .env.example to .env. Set HOOKBRIDGE_ENABLED=true **in both**, HOOKBRIDGE_URL to the backend HTTPS origin and HOOKBRIDGE_API_KEY to a different producer credential per service, scoped to that service's event and monitoring access. Never export a shared key in the launcher shell. Explicit HOOKBRIDGE_ALLOW_LOCAL_HTTP=true works only for SDK loopback development outside production. Disabled services do not publish, receive or backfill events.
3. In Invoice only, set `HB_DESTINATION_ID` to the ID of the saved receiver and supply HOOKBRIDGE_SIGNING_SECRET (at least 32 UTF-8 bytes, provisioned for this destination). During rotation set HOOKBRIDGE_PREVIOUS_SECRET, then remove it after the overlap window. Restart after changes. Keep secrets out of Vite. The SDK receiver handles ownership challenges and signed events before JSON parsing. Expose only the registered POST path (`/webhooks/orders` or `/webhooks/invoices`) on a controlled, verified HTTPS ingress to 127.0.0.1:4002. Preserve raw bytes, signature headers and response status. Keep the ordinary APIs private.
4. Copy scripts/.env.example to scripts/.env on the operator machine only. Supply HOOKBRIDGE_URL, HOOKBRIDGE_PROJECT_ID, HOOKBRIDGE_ADMIN_TOKEN, ORDER_SERVICE_ID, INVOICE_SERVICE_ID and INVOICE_DESTINATION_URL (HTTPS ending in /webhooks/orders). Set INVOICE_DEADLINE_MS to the desired monitoring interval from completion, default 86400000. It never changes the invoice due date.
5. Run `npm run migrate` then `npm run dev`. In another terminal run `npm run hookbridge -- setup` once. Complete the backend ownership challenge and check its final verified status independently. The SDK only exposes initiation. **Stop if verification cannot be confirmed.** After confirmation run `npm run hookbridge -- setup "$VERIFIED_DESTINATION_ID"` using the verified ID. This operator attestation must match the recorded destination. The backend must enforce ownership. Setup subscribes Invoice to order.completed.v1 and publishes the two-step workflow.
6. Complete a new positive order and wait for View invoice on the order page. Open the draft, review the due date and issue it when ready. If the link does not appear, inspect delivery in HookBridge and select Check again. The invoice is generated even if the browser is closed.

Run setup from one operator directory. Keep the ignored .hookbridge.json checkpoint. It records IDs and marks each write pending before sending. After interruption, compare the pending operation against backend records. Fill the corresponding field with its confirmed SDK receipt if committed, or leave it absent only if confirmed unapplied. Clear pending after reconciliation, then rerun. Never delete state to force a retry. Check existing resources before first setup. Only workflows have SDK listing support. An existing same-name workflow requires reconciliation.

### Inspect and recover

Run `npm run logs` from this application directory in a second terminal to follow development webhook logs. Order and Invoice also write to their own process consoles. The local `.hookbridge.log` file contains event metadata and IDs. It is ignored by Git and does not rotate automatically. The browser console reports invoice lookups only.

Use a single route from Order to Invoice for `order.completed.v1`. Invoice publishes `invoice.generated.v1` for monitoring. If a test route sends it back to Invoice, the receiver verifies the signature and matches the event ID, correlation, causation and data against an accepted publication before returning 204 without creating another draft. An early arrival before acceptance can require a retry.

Set the shell variables below from service logs or backend records. Use the original producer for monitoring. Workflow and replay commands use scripts/.env.

```sh
npm run hookbridge -- monitor order "$EVENT_ID"
npm run hookbridge -- monitor invoice "$INVOICE_EVENT_ID"
npm run hookbridge -- workflows "$CORRELATION_ID"
npm run hookbridge -- replay "$EVENT_ID" "$DELIVERY_ID" "Verify committed duplicate" "$REPLAY_KEY"
```

Use a fresh UUID for each intentional replay and reuse it for an uncertain retry of that request. Verify the original delivery belongs to the given event first. Compare the receipt and monitoring history for the same event and a new delivery ID. Check duplicate=true and HTTP 204 in Invoice, with unchanged invoice and payment counts. Replay acceptance only schedules work. Health indicates API liveness. Delivery attempts, consumer acknowledgement and observed workflow steps have separate meanings.

Inspect either database with `sqlite3 orders.db 'SELECT id,event,status,eventId,correlationId,attemptedAt,failure FROM publications'` (substitute the configured path). Pending rows drain on enabled startup and after relevant commits. The SDK uses a 10 second timeout and up to three retries. An uncertain outcome retains the original key. Stop the affected service, correct the cause, confirm backend key retention, then run `npm run order -- --recover "$ROW_ID"` or `npm run invoice -- --recover "$ROW_ID"` for one unresolved row and restart. Never repeat the business action to recover a publication. Investigate conflicts before retrying. Keep one process per database. Protect both databases and backups as business data.

Run `npm test -- tests/hookbridge.test.mjs` to reproduce lost receipts, retransmission, concurrent duplicates, replay, restart and administration with a loopback mock and temporary SQLite files. The browser harness uses a test route map. Neither harness verifies the independent gateway or real HookBridge infrastructure.
