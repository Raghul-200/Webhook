# HookBridge engine

For the merged project use [the root instructions](../../README.md). Install dependencies once from the Webhook root. For standalone commands in `backend/engine`, load `backend/.env` with `node --env-file-if-exists=..\.env` for the API, worker and operator CLI. Do not start a second server on the dashboard API port.

An independent Express 5 API and delivery worker for the [v1 handover](../reference/HookBridge_Backend_Handover.md). The tests import [hookbridge.mjs](../reference/hookbridge.mjs) directly from Section 11. The API and worker need neither the SDK nor a gateway at runtime.

The API commits each receipt, event, matching delivery jobs and workflow observations in the same PostgreSQL transaction. The worker uses row locks to lease jobs across processes, verifies destination ownership, sends signed bytes, retries failures and advances deadlines. Delivery is at least once. Consumer-side deduplication is essential.

Read [contract choices](ASSUMPTIONS.md) for the proposed response shapes, scopes, filters, retry rules, challenge and workflow semantics. [Test evidence](TESTING.md) describes coverage and limits.

## Local setup

Use Node 22.19+ on the 22 line or Node 24, PostgreSQL 15+, npm, and OpenSSL 1.1.1+ for the TLS integration test. Set `DATABASE_URL` and the same stable `HB_MASTER_KEY` in `backend/.env`; standalone processes load this file through their launch commands. Run commands in `Webhook/backend/engine`. The test will use Git for Windows' OpenSSL if present. Set `OPENSSL` to override the executable.

```powershell
node --env-file-if-exists=..\.env --test test/*.test.js
```

PostgreSQL migration [007_hookbridge.sql](../src/db/migrations/007_hookbridge.sql) runs automatically on API, worker and CLI startup. All processes use the same `DATABASE_URL` and `HB_MASTER_KEY`. To migrate a previous SQLite installation, stop all old writers, back up the database, and run from the Webhook root:

```powershell
npm.cmd run import-sqlite -w backend -- 'C:\secure-backups\bridge.sqlite'
```

The importer preserves the SQLite installation ID, credentials, encrypted signing keys and event history, upgrades supported legacy schemas, and commits the import atomically. PostgreSQL engine tables must be empty. Keep the SQLite backup and original master key until verification is complete. The trusted operator CLI has full access to the configured PostgreSQL database. Run it only from a restricted account.

```powershell
node --env-file-if-exists=..\.env src/admin.js provision demo owner Payment Order
node --env-file-if-exists=..\.env src/admin.js issue demo owner Payment
node --env-file-if-exists=..\.env src/admin.js issue demo owner Order
node --env-file-if-exists=..\.env src/admin.js issue demo owner -
node --env-file-if-exists=..\.env src/admin.js inspect demo
node --env-file-if-exists=..\.env src/server.js
```

The dash selects management access. Supply optional space-separated scopes after the service or dash to narrow access. Save each returned `apiKey` in a secret manager. The CLI only displays raw keys on issue or rotation. To replace a credential atomically use `node --env-file-if-exists=..\.env src/admin.js rotate demo KEY_ID`. To invalidate it use `node --env-file-if-exists=..\.env src/admin.js revoke demo KEY_ID`. For a gradual rollout, issue the replacement first and revoke the old key after migration.

The API binds to `127.0.0.1` on `PORT` (default 3000). For production, put a TLS reverse proxy in front of it, preserve the authorization and idempotency headers, and apply inbound limits there. For local SDK calls use `baseURL: 'http://127.0.0.1:3000', allowLocalHttp: true`. No public bootstrap routes exist.

## Start delivery

Generate a 32-byte master key once for a new installation. Store it securely and inject the **same value** into API, worker and secret-staging sessions. Replacing it without re-encryption makes existing signing keys unreadable.

```powershell
# First installation only. Back up this value securely before using it.
$env:HB_MASTER_KEY = node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
$env:DATABASE_URL = 'postgres://username:password@127.0.0.1:5432/webhook_login'
$env:HB_EGRESS_HOSTS = 'hooks.example.com'
node --env-file-if-exists=..\.env src/runner.js
```

Use the [approved receiver formats](../../SERVICE_TARGETS.md) for HB_EGRESS_HOSTS. The worker also accepts project-specific approvals from the dashboard. Delivery pauses while neither source grants access. The service has four delivery slots and one verification slot per process. Set a network firewall policy for the worker as a second control. Include only approved destinations, DNS resolvers and necessary infrastructure. Keep clocks synchronized. Run the worker even if you only use workflow monitoring.

## Register a receiver

1. Call `registerEvent` and `registerDestination` with a management credential. The destination starts pending. Configure the same project and database for the CLI.
2. In a trusted operator terminal with the master key, run `node src/admin.js stage demo DESTINATION_ID`. Transfer the one-time secret securely to the receiver. Then run `node src/admin.js activate demo DESTINATION_ID`.
3. The receiver must answer the challenge on its exact registered URL. For a JSON body with `type` equal to `hookbridge.challenge`, check the expected destination ID and format, then return HTTP 200 with the following header. The receiver should only respond to challenges for the destination it owns.
   
   ```js
   import { createHmac } from 'node:crypto';
   const proof = createHmac('sha256', secret)
     .update('verify.' + challengeId + '.' + nonce)
     .digest('hex');
   res.set('X-HookBridge-Proof', proof).status(200).end();
   ```

4. Call `verifyDestination` with the management credential. Check `node src/admin.js inspect demo` for `verified` before calling `createSubscription`. A failed proof or expired challenge needs a fresh verification request. Do not feed an unsigned challenge into business logic.
5. For real webhook requests, use `express.raw({type:'application/json', limit:'256kb', inflate:false})` before any JSON middleware. Pass the untouched bytes and lowercase Node headers to the SDK handler. Its `processOnce` callback must atomically deduplicate by business identity or event ID and commit the change before returning. See the [TLS test](test/delivery.test.js) for a receiver and duplicate handling.
6. For rotation, stage a fresh secret, deploy `secrets: [newSecret, oldSecret]` to the receiver, then activate it. Retire the previous secret at the receiver after outstanding requests and the timestamp tolerance window have elapsed. Only one signature is sent per request. Staging again replaces the unused staged key.

## Recovery and operation

- Use `getEventStatus`, `getDeliveries` and `getDeliveryAttempts` to inspect delivery progress. A `dead_letter` job remains available for review. Use `replayDelivery` with a reason and a stable idempotency key for deliberate redelivery. Consumer deduplication still applies.
- After a lost admin response, reconcile by name, canonical URL digest, event/destination pair, or workflow version with `inspect` and `listWorkflows` before retrying. The digest is SHA-256 of `new URL(url).href`. Inspection omits full URLs and secrets.
- Restart the worker against the same database after a crash. Expired claims are recovered without a separate broker. Monitor dead letters, pending challenges, queue age, deadline lag, disk space and backup health. Liveness reports API availability only.
- PostgreSQL transactions, uniqueness constraints, advisory locks and `SKIP LOCKED` coordinate API requests and multiple workers. Back up PostgreSQL and protect the database role and stable master key. Event payloads, URLs, schemas and replay reasons are application data. Keys and signing secrets have separate protections. No automatic retention or hosted deployment is included.
