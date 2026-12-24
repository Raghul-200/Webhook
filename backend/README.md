# Webhook Login API

Run npm.cmd run dev in this folder after installing dependencies from the root. src/index.ts initializes the schema and starts the listener. src/app.ts composes the Express application for both the server and tests.

The API prefix is /api/v1/auth. The original /api/auth prefix remains available. POST /register accepts name, email and password. POST /login accepts email and password. Both set a one-hour HttpOnly session cookie. GET /me returns the signed-in user. POST /logout with an empty JSON object revokes all sessions for that user. Send application/json for all POST requests.

Controllers handle HTTP, services manage JWT and password verification, validators check inputs and repositories execute parameterized SQL. The startup migration creates the user table if absent. No seeds run.
