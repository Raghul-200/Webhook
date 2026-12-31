# Webhook Login

Use Node 22.19+ and PostgreSQL 15+. Open the root folder in VS Code. Run npm.cmd ci once on a fresh checkout. The root lockfile covers both npm workspaces.

## Local development

This machine already has backend/.env and frontend/.env. For a fresh checkout copy each .env.example to .env in the same directory. Set DATABASE_URL and a random JWT_SECRET in backend/.env. Generate a secret with the following command.

    node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"

Check that PostgreSQL is running on the port in backend/.env. This setup uses webhook_login on port 5432.

Run both servers with npm.cmd run dev. For separate terminals use npm.cmd run frontend and npm.cmd run backend instead. Stop development with Ctrl+C.

| Page | Browser URL | Express API |
| --- | --- | --- |
| Login | http://localhost:5173/webhook/login | POST http://localhost:3000/webhook/login |
| Register | http://localhost:5173/webhook/register | POST http://localhost:3000/webhook/register |
| Home | http://localhost:5173/webhook/home | GET http://localhost:3000/webhook/home |

Vite loads the browser URLs from frontend/.env. It forwards JSON requests to VITE_API_BASE_URL so the JWT cookie stays on the same origin. Express reads the API paths from backend/.env. Keep the paths and ports aligned between both files. Restart both servers after configuration changes. The home page is intentionally blank. Signed-out visitors are redirected to login.

## Verification

Run npm.cmd run build for both workspaces. After initial server startup use npm.cmd test to exercise authentication in a PostgreSQL temporary table.

## Source layout

- frontend/src contains React TSX pages and components, session hooks, typed API calls, styles and utilities.
- backend/src separates configuration, migrations, routes, middleware, controllers, services, validators, repositories and types. See backend/README.md.
- Keep private configuration and live PostgreSQL data outside synced storage for deployments. Use a dedicated database role, HTTPS reverse proxy and NODE_ENV=production. After building, npm.cmd start serves the compiled backend and production frontend together.
