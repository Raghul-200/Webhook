# Webhook Login API

Run npm.cmd run dev in this folder after installing dependencies from the root. src/index.ts initializes the schema and starts the listener. src/app.ts composes the Express application for both the server and tests.

The API prefix is http://localhost:3000/webhook. The older /api/auth and /api/v1/auth prefixes still support the original endpoints including /me. POST /register accepts name, email and password. POST /login accepts email and password. Both set a one-hour HttpOnly session cookie. GET /home returns the signed-in user. POST /logout with an empty JSON object revokes all sessions for that user. Send application/json for all POST requests.

Controllers handle HTTP, services manage JWT and password verification, validators check inputs and repositories execute parameterized SQL. The startup migration creates the user table if absent. No seeds run.

## Account activity

The backend terminal prints the connected database and registered account count at startup. Registration and login requests log a UTC timestamp, outcome, HTTP status and, on success, the account ID. Passwords, tokens and email addresses are excluded.

Open src/db/account_activity.sql in the pgAdmin Query Tool and press F5 to view accounts. Registration sets created_at. Each successful password login updates last_login_at and increments login_count. Automatic sign-in after registration and session checks do not increment the count. Tracking starts when the migration is installed.
