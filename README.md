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

Vite loads the browser URLs from frontend/.env. It forwards JSON requests to VITE_API_BASE_URL so the JWT cookie stays on the same origin. Express reads the API paths from backend/.env. Keep the paths and ports aligned between both files. Restart both servers after configuration changes. Signed-out visitors are redirected to login.

## Create a project

1. Sign in. Choose **Create project** if you have existing projects. Enter your organization and the domain that will serve the verification handler.
2. Enter a full HTTP or HTTPS URL for each backend service. Use **Add** to add another endpoint. **Next** includes the last URL in the field and saves the project.
3. Copy the secret key before leaving the page. **Copy .env line** prepares a `WEBHOOK_SECRET` assignment for the developer’s backend. Set it in the server environment for the domain and restart the service. Keep it out of client code and source control.
4. Expand **Domain verification request**. For Node.js, use **Copy handler** and add the example to your Express module after JSON parsing and before catch-all routes. The snippet includes your domain and project ID. Restart or deploy the service.
5. Select **Verify** to check the response from your domain. Confirm that you saved the key and choose **Done**. You can also finish setup and verify later from **Projects**.

## Manage projects

Use the left menu to open a saved project or choose a filter. On smaller screens the menu opens from the top-left button. New sessions expire seven days after sign-in or registration. Sign out from the account menu to end sessions early.

**Configured** filters to projects whose latest verification succeeded. **Pending** includes projects awaiting verification or with a failed check. **Verify again** sends a new challenge. Each result is a snapshot of the response at that time. Delivery to individual endpoints is outside this check.

Public domains must accept HTTPS POST requests at `/.well-known/webhook-verification`. For local development, set the project domain to `localhost` and run the developer’s backend on 127.0.0.1 port 4000. Override that port with `LOCAL_VERIFICATION_PORT` in this app’s backend/.env. Local checks are disabled in production.

The trash button asks for confirmation before permanently deleting the project, its endpoint records and its verification data. Remove the associated secret and handler from the developer’s server separately.

## Verification

Run npm.cmd run build for both workspaces. Use npm.cmd test to exercise authentication, project creation, verification and deletion with PostgreSQL temporary tables and a local Express receiver.

## Source layout

- frontend/src contains React TSX pages and components, session hooks, typed API calls, styles and utilities.
- backend/src separates configuration, migrations, routes, middleware, controllers, services, validators, repositories and types. See backend/README.md.
- Keep private configuration and live PostgreSQL data outside synced storage for deployments. Use a dedicated database role, HTTPS reverse proxy and NODE_ENV=production. After building, npm.cmd start serves the compiled backend and production frontend together.
