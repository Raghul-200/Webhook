# Webhook Testing Application — Ledgerly MVC

A single-business workspace for customer records, orders, invoices and manual payment bookkeeping. React, React Router and Tailwind run in one Vite client. Two independent TypeScript and Express processes store data on local disk.

Ledgerly is the business application for a future webhook integration. This version keeps invoice creation manual. The separate delivery system, event publishing and webhook receiver have not been added.

## Quick start

Use Node.js 24.12 or newer in the 24 LTS series, npm and a writable local directory. Run all commands from the project root. No account, cloud service or separately installed SQLite server is needed.

```sh
npm ci
npm run migrate
# Optional, only on empty databases with services stopped
npm run seed
npm run dev
```

Open http://127.0.0.1:5173. Without the seed, set your business name under Settings and add a customer. Create an order, confirm it, start processing and complete it. Generate and issue an invoice, download the PDF or print the details page, then record the full amount after receiving payment. Cancelling any invoice permanently uses that order's invoice slot.

The seed writes fictional customers, orders and payments to the configured databases. It refuses to populate databases containing customers or invoices. To start clean after experimenting, stop the services and choose two fresh database paths.

## Processes and configuration

| Command         | Default                    | Configuration                        |
| --------------- | -------------------------- | ------------------------------------ |
| npm run order   | 127.0.0.1 port 4001        | services/order/.env                  |
| npm run invoice | 127.0.0.1 port 4002        | services/invoice/.env                |
| npm run web     | 127.0.0.1 port 5173        | frontend/.env                        |
| npm run dev     | all three processes        | same files                           |
| npm run migrate | initialize or upgrade both | each server also migrates at startup |

After installing dependencies at the root, you can also run `npm --prefix services/order run dev` and `npm --prefix services/invoice run dev` separately. Each service package offers `dev`, `migrate` and `start` scripts. Run the root build before using `start`. Both packages use the root lockfile and shared code.

Copy the respective .env.example files to .env for overrides. Shell variables take precedence. ORDER_DB and INVOICE_DB default to orders.db and invoices.db relative to the working directory. Parent directories must exist. Set ORDER_PORT and INVOICE_PORT independently. The invoice process reads ORDER_URL and TIMEOUT_MS (5000 by default). Start the API gateway separately with npm start in its directory before opening the UI. Vite proxies /api/v1/ to GATEWAY_URL (default http://127.0.0.1:3000) from frontend/.env. Use origin URLs without a trailing slash. ORIGIN controls direct browser CORS access in each service. The supplied UI uses same-origin proxy routes. Use Ctrl+C to stop a process or the combined launcher. SIGTERM and SIGINT close listeners and database handles.

## Checks

```sh
npm test
npm run lint
npm run build
# Optional Chromium workflow after build
npx playwright install chromium
npm run browser
```

Alternatively set CHROMIUM to an installed Chromium executable for the browser test. The tests use temporary databases or in-memory stores and ephemeral ports. The browser test serves the production bundle in an isolated test harness. Use npm run format for Prettier.

## Independent deployment

Run npm ci and npm run build in a build directory. Each backend deployment needs package.json, package-lock.json, dist/shared and its own dist/services subdirectory. Run npm ci --omit=dev, supply environment variables, then run the appropriate command from that directory.

```sh
node dist/services/order/server.js
node dist/services/invoice/server.js
```

Keep node_modules in the working directory for the embedded PDF font. Pass --migrate to either entry point for migration only. Keep data outside replaceable build directories, on separate persistent paths. Configure a process supervisor to restart each service independently. For the static frontend, serve frontend/dist with index.html as the SPA fallback. Example Nginx locations inside a **private, loopback-only** server block with root pointing to that directory are below.

```nginx
location /api/v1/ { proxy_pass http://127.0.0.1:3000; }
location / { try_files $uri $uri/ /index.html; }
```

The app has no sign-in. Keep it local to a trusted machine. Before any network exposure, enforce authentication, authorization, CSRF protection and TLS at a trusted gateway covering both APIs and the UI. Keep direct backend ports private. Avoid serving the project root or database files. Public hosting and jurisdiction-specific tax compliance are outside this build.

See [architecture](ARCHITECTURE.md), [API examples](docs/API.md), [database notes](docs/DATABASE.md) and the [delivery report](REPORT.md).
