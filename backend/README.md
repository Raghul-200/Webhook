# Webhook backend

Use [the root guide](../README.md) to launch all processes. The session API below shares the Express listener with the bearer-authenticated HookBridge API under /v1. Each API keeps its own authentication, request limits and error format.

GET /webhook/projects/:id/messaging returns the owner's current service status. POST to that path accepts connect, issue, revoke, stage, verify, subscribe, unsubscribe and replay. The [request validator](src/services/bridge.ts) defines each shape. The [engine adapter](engine/src/dashboard.js) uses the same catalog, credentials, ownership challenges and durable replay functions as the CLI and SDK. GET /webhook/admin and POST /webhook/admin/replay require a server-configured administrator. The developer UI polls the active project every five seconds and the admin view updates every ten seconds.


Run npm.cmd run dev in this folder after installing dependencies from the root. src/index.ts initializes the schema and starts the listener. src/app.ts composes the Express application for both the server and tests.

The API prefix is http://localhost:3000/webhook. The older /api/auth and /api/v1/auth prefixes still support the original endpoints including /me. POST /register accepts name, email and password. POST /login accepts email and password. Both issue a JWT and an HttpOnly session cookie that expire after seven days. GET /home returns the signed-in user without extending the session. POST /logout with an empty JSON object revokes all sessions for that user. Send application/json for all POST requests.

Controllers handle HTTP, services manage JWT and password verification, validators check inputs and repositories execute parameterized SQL. Startup migrations create the user, project and endpoint tables if absent. No seeds run.

## Projects

All /webhook/projects routes require a current session and operate on the owner’s projects. POST accepts JSON with an organizationName, an optional domain (hostname or localhost) and 1–10 unique HTTP(S) endpoints. Bare host:port values default to HTTPS. PATCH /webhook/projects/:id updates saved settings. See [target configuration](../SERVICE_TARGETS.md) for examples and migration details.

    {
      "organizationName": "Example",
      "domain": "example.org",
      "endpoints": ["https://api.example.org/orders", "https://api.example.org/messages"]
    }

POST returns HTTP 201 with the normalized fields, id, verification details and a one-time secretKey. Each key contains 32 random bytes encoded as base64url with a whsec_ prefix. The SHA-256 digest of the complete key is saved. Treat this digest as a credential because it can generate verification proofs.

GET returns the signed-in user's projects and ordered endpoints without keys or hashes. Endpoint URLs are stored as entered after URL normalization. Keep credentials out of URLs.

DELETE /webhook/projects/:id returns 204 after removing the project and cascading its endpoints. A missing project or another owner’s ID returns 404.

## Domain verification

POST /webhook/projects/:id/verify with an empty JSON object triggers a synchronous check for projects with a domain. IP-only projects return dnsStatus=not_required without a network request. The server reads the domain from the saved project. Public checks use HTTPS on port 443, reject non-public resolved addresses and redirects, and time out after six seconds. In development only, localhost uses loopback HTTP on LOCAL_VERIFICATION_PORT (default 4000).

The receiving server must handle POST /.well-known/webhook-verification. The JSON request contains the normalized domain, projectId and a fresh 32-byte challenge encoded as lowercase hex. Validate the domain and project ID against your own configuration. Derive the HMAC key as the raw SHA-256 bytes of the complete WEBHOOK_SECRET string. Compute HMAC-SHA256 over the following UTF-8 string with the placeholders substituted and no trailing newline.

    webhook-v1:<domain>:<projectId>:<challenge>

Respond with HTTP 200 and a small JSON object containing the lowercase hexadecimal digest in the `proof` field. See [the Express handler](../frontend/src/examples/verification.mjs). The example assumes one project per backend. For shared domains, dispatch by project ID and use the corresponding server-side secret.

The verification API returns HTTP 200 with checkedAt and verificationError for completed attempts, including failed checks. A project is configured when checkedAt is present and verificationError is null. A failed recheck replaces the previous success. Neither secret nor digest is sent in the challenge.

## Account activity

The backend terminal prints the connected database and registered account count at startup. Registration and login requests log a UTC timestamp, outcome, HTTP status and, on success, the account ID. Passwords, tokens and email addresses are excluded.

Open src/db/account_activity.sql in the pgAdmin Query Tool and press F5 to view accounts. Registration sets created_at. Each successful password login updates last_login_at and increments login_count. Automatic sign-in after registration and session checks do not increment the count. Tracking starts when the migration is installed.
