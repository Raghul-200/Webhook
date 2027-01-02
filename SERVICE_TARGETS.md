# Service targets and domain verification

## Using the dashboard

Choose **Projects > Edit targets**. Keep one address per service in the ordered endpoint list. Use **Add** for more services. For an IP-only project, clear **Domain**, replace every hostname with an IP address and port, and save. The project shows **DNS not required** under **Configured**. You can immediately select **Service messaging > Connect services**.

| Domain field | Example endpoints | Project check |
| --- | --- | --- |
| Empty | `10.0.1.25:8080`, `[2001:db8::1]:8080` | Skipped |
| Empty | `api.example.com:8080`, `10.0.1.25:8080` | Verify api.example.com |
| example.com | `10.0.1.25:8080` | Verify example.com |
| example.com | `https://api.example.com:8443/orders` | Verify example.com |

The first hostname supplies the verification domain if no explicit domain is supplied. The Domain field accepts a hostname without a port. The existing domain check still resolves public DNS addresses and sends an HTTPS challenge to the project domain on port 443. The existing localhost development exception still applies. No TXT record is needed. A mixed list represents separate service positions with independent subscriptions. There is no automatic failover.

Bare targets use HTTPS. Supply a decimal port from 1 through 65535. Full HTTP(S) URLs can omit the port and retain their existing protocol defaults. Use brackets for IPv6. The form and API reject ambiguous IPv4 formats, malformed DNS labels, credentials, fragments, duplicate normalized URLs, and invalid ports.

## Session API

- `POST /webhook/projects` accepts the existing organizationName and endpoints array of 1 to 10 strings. The domain field is optional. Normalized URLs are returned.
- `PATCH /webhook/projects/:id` accepts JSON containing one or more of organizationName, domain and endpoints. Only the owner can update a project. Omitted fields retain their saved values. Set domain to null or a blank string to clear it. The entire endpoint array is replaced when supplied. The response is the saved project without the secret.
- `GET /webhook/projects` and the project write responses include `domain: null`, `verificationUrl: null`, `dnsStatus: "not_required"`, `checkedAt: null` and `verificationError: null` for IP-only projects. The status is derived from the validated configuration. Clients cannot set it.
- `POST /webhook/projects/:id/verify` returns HTTP 200 and the following body for an IP-only project, with no network request. Domain projects retain the existing response shape, errors and challenge.

```json
{"dnsStatus":"not_required","checkedAt":null,"verificationError":null}
```

Example PATCH body to switch an existing project to IP-only mode

```json
{"domain":null,"endpoints":["10.0.1.25:8080","[fd00::25]:8443"]}
```

Changing the domain clears prior check timestamps and errors. Adding a domain returns the project to pending verification. Keep the project secret for future changes. A check started before a settings update cannot overwrite newer settings.

## Delivery and editing safety

Skipping project DNS verification does not skip the separate receiver ownership challenge. HTTPS receivers need a valid certificate matching the DNS name or IP address. The worker must have network access to the receiver. HTTP endpoints can serve as sender identities. For development only, a private IPv4 or IPv6 unique-local literal can also receive over HTTP. Approve the exact scheme and port, for example `http://10.122.116.29:4000` or `http://[fd00::25]:80`. An approval without a scheme permits HTTPS only. HTTP receivers keep the same proof, signature and acknowledgement requirements. See the [operator walkthrough](WEBHOOK_HANDOFF.md#private-http-walkthrough). Existing connected projects need no database migration. Stage the first secret to create any missing receiver.

Use the admin dashboard to approve individual receivers. For optional host-wide approval, set HB_EGRESS_HOSTS on both API and worker. A bare DNS name approves port 443 only. All IPs and non-default ports require exact entries, for example `api.example.com:8080,10.0.1.25:8080,[fd00::25]:8443`. Use the normalized address displayed in the dashboard. Only allow services you control. DNS targets must resolve exclusively to public IPs. RFC 1918 and IPv6 unique-local literals require explicit address and port approval. Loopback, link-local, metadata and documentation ranges stay ineligible for delivery. In particular, 2001:db8::1 is valid for configuration examples only. Saving and connecting do not depend on outbound reachability.

Service IDs follow endpoint positions. Replacing, shifting or removing a connected position revokes its publish keys, retires its old receiver, removes incoming subscriptions and cancels queued deliveries for that receiver. An already dispatched request can finish. Unchanged positions retain keys and verification. Existing event type definitions remain tied to their producer position. Configure new credentials and receiver subscriptions for replacements. Unrelated project settings do not rotate credentials.

## Deployment and migration

1. Stop old API and worker processes and back up PostgreSQL, the legacy SQLite file and the signing master key. Deploy the matching API, worker, frontend and shared directory together. Run `npm.cmd run build` from Webhook.
2. Startup automatically applies PostgreSQL migration 006. It makes relay_projects.domain nullable and adds target_version with default zero. The ordered relay_endpoints schema is unchanged. Existing domain values and check results are preserved.
3. Before starting the new engine against existing data, set `DATABASE_URL` to the PostgreSQL target and use the original `HB_MASTER_KEY`. Run `npm.cmd run import-sqlite -w backend -- "C:\path\to\bridge.sqlite"` from Webhook. The importer upgrades supported SQLite schemas and copies all engine state transactionally, including encrypted signing keys and the installation ID. It refuses to merge into nonempty engine tables. Keep the SQLite backup until the import is verified. PostgreSQL migration 007 is applied automatically at startup.
4. The stores commit separately. If an edit is interrupted, refresh and retry the same settings. The version check rejects stale service operations. Never run an older dashboard against IP-only rows.

## Changed files

Paths are relative to Webhook. Generated build outputs are excluded.

| Paths | Purpose |
| --- | --- |
| shared/targets.js, shared/targets.d.ts | Shared parsing, normalization, type declarations and domain selection |
| backend/src/validators/project.validator.ts | Create and patch validation |
| backend/src/config/database.ts, backend/src/db/migrations/006_service_targets.sql | Register and apply PostgreSQL schema changes |
| backend/src/repositories/project.repository.ts | Transactional endpoint replacement and versioned verification writes |
| backend/src/services/project.service.ts, backend/src/services/bridge.ts | Conditional checks, owner updates and service access |
| backend/src/controllers/project.controller.ts, backend/src/routes/index.ts | Authenticated JSON PATCH endpoint |
| backend/engine/src/db.js, backend/engine/src/dashboard.js, backend/engine/src/dashboard.d.ts | PostgreSQL engine storage, async service reconciliation and adapter types |
| backend/engine/src/egress.js, backend/engine/src/worker.js | Port-aware HTTPS delivery, IP handling and cancelled retries |
| frontend/vite.config.ts, frontend/src/api/projects.api.ts | Shared module access, PATCH client, optional domain and skipped status |
| frontend/src/components/projects/ProjectForm.tsx, frontend/src/components/projects/Projects.tsx, frontend/src/pages/HomePage.tsx | Create, edit and refresh targets |
| frontend/src/components/projects/DomainVerification.tsx, frontend/src/components/projects/SecretKey.tsx, frontend/src/components/projects/ProjectMenu.tsx, frontend/src/components/projects/Messaging.tsx, frontend/src/styles/home.css | Conditional controls, indicators, target guidance and styling |
| backend/tests/auth.test.ts, backend/tests/messaging.ts | PostgreSQL migrations and authenticated integration coverage |
| backend/engine/test/targets.test.js, backend/engine/test/delivery.test.js | Parser, port, transport and address restrictions |
| README.md, SERVICE_TARGETS.md, backend/README.md, backend/.env.example, backend/engine/README.md, backend/engine/ASSUMPTIONS.md, backend/engine/TESTING.md | Configuration, operating notes and test results |
