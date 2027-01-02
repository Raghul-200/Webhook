# Webhook

The React frontend and the Express backend share one npm workspace. Run commands from this directory. The frontend provides a developer workspace and an administrator view. The backend serves the session API and the original HookBridge v1 API on one port. A separate worker verifies receivers, delivers events, retries failures and monitors workflow deadlines.

- PostgreSQL stores accounts, login activity, projects, domain checks and an optional link to a HookBridge installation.
- PostgreSQL stores the application and HookBridge engine state. The API and worker must share `DATABASE_URL`, the stable `HB_MASTER_KEY` and the receiver allowlist.
- The SDK remains in [backend/reference](backend/reference/hookbridge.mjs). The [engine](backend/engine/README.md) can also run independently. See the [v1 contract](backend/reference/HookBridge_Backend_Handover.md) and [policy decisions](backend/engine/ASSUMPTIONS.md).

## Starting an existing installation

Use the merged API as the sole dashboard writer. Stop the old app before switching over. This workspace uses the previous local PostgreSQL configuration. Startup adds a nullable engine_id column and leaves unlinked projects available for setup. Avoid running the old dashboard against linked projects because it does not revoke keys on deletion.

To reuse an earlier HookBridge SQLite database, stop its writers and make a SQLite-consistent backup. Set `DATABASE_URL` to the PostgreSQL target and use the original `HB_MASTER_KEY`, then run `npm.cmd run import-sqlite -w backend -- "C:\path\to\bridge.sqlite"`. The import upgrades legacy SQLite schemas and copies engine records in one PostgreSQL transaction; it refuses to merge into nonempty engine tables. Keep the SQLite backup until the migrated data and receiver secrets have been verified. See [service target changes](SERVICE_TARGETS.md) for deployment details.


Use Node 22.19+ on the 22 line or Node 24, PostgreSQL 15+ and OpenSSL for tests. Open the root folder in VS Code. Run npm.cmd ci once on a fresh checkout. The root lockfile covers both npm workspaces.

## Local development

This machine already has backend/.env and frontend/.env. For a fresh checkout copy each .env.example to .env in the same directory. Set DATABASE_URL and a random JWT_SECRET in backend/.env. Generate a secret with the following command.

    node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"

Check that PostgreSQL is running on the port in backend/.env. This setup uses webhook_login on port 5432.

Run `npm.cmd run dev` to start Vite, the API and the worker. For separate terminals use `npm.cmd run frontend`, `npm.cmd run backend` and `npm.cmd run worker`. Stop with Ctrl+C. The SDK uses the API origin http://localhost:3000 with allowLocalHttp enabled only for local development.

Set a stable 64-character hexadecimal `HB_MASTER_KEY` in `backend/.env`; the API and worker must use the same value. For a new installation, generate it with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Never replace the key for an installation that has encrypted receiver secrets.

## Service approvals

Developers open **Projects → Service messaging → Services** and select **Request approval** on a receiver. A sender that only publishes needs no approval. The operator opens **[Admin home](http://localhost:5173/admin/home) → Service approvals → Pending** and checks the developer, project, service and URL before choosing **Approve** or **Reject**. The developer installs the receiver secret and destination ID, then selects **Activate & verify**. Add a route after successful proof.

Decisions apply to the requested project and destination. The worker picks them up automatically within five seconds. Use **Approved → Revoke** to pause that receiver. Already dispatched requests may finish. Reapproval requires another proof. Changing the target retires its request. The **Closed** list shows rejected and revoked requests until resubmission. PostgreSQL migration 007 creates receiver request storage without auto-approving existing services.

### Optional server-wide access

HB_EGRESS_HOSTS in backend/.env grants access to listed hosts across all projects independently of dashboard approvals. Leave it empty for dashboard-only approval. Bare DNS names permit HTTPS on port 443. Specify the exact host and port for other ports and for every IP literal. Restart both processes after changes. With no static entries or dashboard approvals, delivery and verification pause. DNS answers must be public. Private IP literals require explicit operator approval of that address and port. Loopback delivery stays blocked.

For a trusted development network, use an explicit HTTP receiver URL and approve its private IP and port with the scheme, e.g. `HB_EGRESS_HOSTS=http://10.122.116.29:4000`. Keep existing entries. Production delivery requires HTTPS. See the [private HTTP walkthrough](WEBHOOK_HANDOFF.md#private-http-walkthrough).

## Administrator access

Use [Admin sign in](http://localhost:5173/admin/login) for the separate operator dashboard at `/admin/home`. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `backend/.env`. Use a unique password of 12–128 characters. Quote values containing #. Leave both blank to disable this login. Restart the backend after changes. The operator session lasts eight hours or until logout or backend restart. The operator login is independent of developer registration. Keep the file private and outside version control.

Accounts start as developers. Find the account UUID under Account. An operator can add trusted UUIDs to ADMIN_USER_IDS in backend/.env and restart the API. Verify the account identity before granting access. Admin operations shows worker health, project totals and unreplayed failures across active dashboard projects. An admin can queue a replay with a reason. This role cannot view other owners' secrets or change their routes. Remove the UUID and restart to withdraw access.


| Page | Browser URL | Express API |
| --- | --- | --- |
| Login | http://localhost:5173/webhook/login | POST http://localhost:3000/webhook/login |
| Register | http://localhost:5173/webhook/register | POST http://localhost:3000/webhook/register |
| Home | http://localhost:5173/webhook/home | GET http://localhost:3000/webhook/home |

Vite loads the browser URLs from frontend/.env. It forwards JSON requests to VITE_API_BASE_URL so the JWT cookie stays on the same origin. Express reads the API paths from backend/.env. Keep the paths and ports aligned between both files. Restart both servers after configuration changes. Signed-out visitors are redirected to login.

## Create a project

1. Sign in. Choose **Create project** if you have existing projects. Enter your organization and optionally a verification domain. A blank domain uses the first hostname in the list. IP-only lists skip domain verification.
2. Enter a full HTTP or HTTPS URL or a host and port such as `api.example.com:8080`, `10.0.1.25:8080` or `[2001:db8::1]:8080` for each backend service. Use **Add** to add another endpoint. **Next** includes the last URL in the field and saves the project.
3. For IP-only projects, choose **Done** and continue to **Connect services**. Save the secret if you might add a domain later. For projects with domains, copy the secret key before leaving the page. **Copy .env line** prepares a `WEBHOOK_SECRET` assignment for the developer’s backend. Set it in the server environment for the domain and restart the service. Keep it out of client code and source control.
4. Expand **Domain verification request**. For Node.js, use **Copy handler** and add the example to your Express module after JSON parsing and before catch-all routes. The snippet includes your domain and project ID. Restart or deploy the service.
5. Select **Verify** to check the response from your domain. Confirm that you saved the key and choose **Done**. You can also finish setup and verify later from **Projects**.

## Connect services

1. After domain verification or when **DNS not required** appears, open **Projects > Service messaging > Connect services**. This operation can be repeated safely. Each saved URL maps to an ordered service ID such as service-1. Receiving requires an approved address and port and a successful receiver challenge. Use HTTPS or an explicitly approved private HTTP receiver in development.
2. Select **Issue publish key** for a sender. Save HB_API_KEY on that service and set HB_BASE_URL to the API origin. The dashboard shows the raw key once. It grants events:publish for that service. For rotation issue a second key, switch the sender and revoke the old key.
3. Select **Stage signing secret** for each receiver. Save HB_SIGNING_SECRET and HB_DESTINATION_ID on the receiver. Copy [receiver.mjs](backend/reference/receiver.mjs) and [hookbridge.mjs](backend/reference/hookbridge.mjs) together into the Express service. Follow the dashboard's Node.js integration guide. Mount the receiver on the exact saved path before express.json. Implement processOnce so the event ID and business changes commit atomically. WEBHOOK_SECRET is only for the separate project domain check.
4. Deploy the receiver, then click **Activate & verify**. Wait for verified. If verification fails check the allowlist, TLS, handler path, destination ID and secret before retrying. For rotation install the staged secret alongside the old one as HB_PREVIOUS_SECRET before activating. Retire the previous secret after outstanding requests and the signature tolerance window have elapsed.
5. Under **Routes**, choose the producer, event name and verified receiver. Add another route to fan out to another service. For a response, use a distinct event name with the second service as producer. New events accept a JSON object by default. Use the management SDK for custom schemas, filters, retry policies and workflow definitions. Removing a route stops future routing and leaves accepted deliveries intact.
6. Publish using the SDK and a stable idempotency key. **Activity** shows the latest 30 routing records, including events without matching routes, attempts, errors and retry times. HTTP 202 means accepted. Only a receiver's HTTP 204 confirms delivery. Retries and manual replay may deliver the same event more than once.

Project deletion revokes keys, cancels queued work, clears receiver URLs and signing secrets, and retires the project before removing PostgreSQL records. A request already in flight can still arrive. Historical events and attempts remain for audit. If deletion is interrupted, repeat it. An installation mismatch blocks changes until the original database is restored.

## Manage projects

Use the left menu to open a saved project or choose a filter. On smaller screens the menu opens from the top-left button. New sessions expire seven days after sign-in or registration. Sign out from the account menu to end sessions early.

Choose **Edit targets** to update a saved project. Clear the domain and use only IP endpoints to switch to IP-only mode. **Configured** includes IP-only projects and projects whose latest domain verification succeeded. **Pending** includes projects awaiting verification or with a failed check. **Verify again** sends a new challenge. Each result is a snapshot of the response at that time. Delivery to individual endpoints is outside this check.

Public domains must accept HTTPS POST requests at `/.well-known/webhook-verification`. For local development, set the project domain to `localhost` and run the developer’s backend on 127.0.0.1 port 4000. Override that port with `LOCAL_VERIFICATION_PORT` in this app’s backend/.env. Local checks are disabled in production.

The trash button asks for confirmation before permanently deleting the project, its endpoint records and its verification data. Remove the associated secret and handler from the developer’s server separately.

## Verification

Run npm.cmd run build for both workspaces. Use npm.cmd test to exercise authentication, project creation, verification and deletion with PostgreSQL temporary tables and a local Express receiver.

## Source layout

- frontend/src contains React TSX pages and components, session hooks, typed API calls, styles and utilities.
- backend/src separates configuration, migrations, routes, middleware, controllers, services, validators, repositories and types. See backend/README.md.
- Keep private configuration and PostgreSQL data outside synced storage for deployments. Use a dedicated database role. For production set `NODE_ENV=production`, `DATABASE_URL` and `HB_MASTER_KEY`. Put the API behind HTTPS. After building, `npm.cmd start` serves the frontend and API and starts the worker. Keep `shared`, `backend/engine` and `backend/src/db/migrations` with the built files. The local operator CLI is available with `npm.cmd run admin -- inspect PROJECT_ID`. See [test notes](backend/engine/TESTING.md).
