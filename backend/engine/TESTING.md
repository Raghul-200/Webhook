# Integration and failure tests

Run from the `Webhook` root with Node 22.19+ or Node 24, PostgreSQL 15+, and OpenSSL available:

```powershell
npm.cmd ci --ignore-scripts
npm.cmd test
```

Engine tests load `backend/.env`, create isolated PostgreSQL schemas, and remove them after each test. TLS certificates and SQLite import fixtures are written only under the engine's local test scratch directory and removed during cleanup.

The backend suite covers account and project behavior, the dashboard/API-to-worker flow, service approvals, receiver proof, event delivery, replay, revocation, project retirement and multi-process database access. Engine tests cover API contract behavior, idempotency under contention, transaction rollback, worker claim recovery, retries, workflow deadlines, TLS delivery, egress restrictions and SQLite migration.

`migration.test.js` imports a representative SQLite v4 installation into an isolated PostgreSQL schema and verifies the installation ID, encrypted signing key bytes, event payload, sequences and related engine records. The importer supports SQLite schema versions through 4 and will not merge into a PostgreSQL engine schema containing application records.

No public destination, live DNS change, firewall or cloud metadata service is contacted. The TLS tests replace DNS resolution and map the final connection to a local receiver. Backup recovery, production networking, long-duration load and soak tests, Node 24, and external services were not tested.
