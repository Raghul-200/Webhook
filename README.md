# Webhook Login

Use Node 22.19+ and PostgreSQL 15+. Open the root folder in VS Code. Run npm.cmd ci once on a fresh checkout. The root lockfile covers both npm workspaces.

## Local development

This machine already has backend/.env and frontend/.env. For a fresh checkout copy each .env.example to .env in the same directory. Set DATABASE_URL and a random JWT_SECRET in backend/.env. Generate a secret with the following command.

    node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"

If the existing local PostgreSQL cluster is stopped, run this in PowerShell from the root.

    & 'C:\Program Files\PostgreSQL\18\bin\pg_ctl.exe' -D .pgdata -l pg.log -o "-p 55439 -h 127.0.0.1" start

Run both servers with npm.cmd run dev. To use separate terminals run npm.cmd run frontend and npm.cmd run backend instead. Open http://127.0.0.1:5173/login or http://127.0.0.1:5173/register. Vite proxies /api to Express on port 3000. Stop development with Ctrl+C.

## Verification

Run npm.cmd run build for both workspaces. After initial server startup use npm.cmd test to exercise authentication in a PostgreSQL temporary table.

## Source layout

- frontend/src contains React TSX pages and components, session hooks, typed API calls, styles and utilities.
- backend/src separates configuration, migrations, routes, middleware, controllers, services, validators, repositories and types. See backend/README.md.
- Keep private configuration and live PostgreSQL data outside synced storage for deployments. Use a dedicated database role, HTTPS reverse proxy and NODE_ENV=production. After building, npm.cmd start serves the compiled backend and production frontend together.
