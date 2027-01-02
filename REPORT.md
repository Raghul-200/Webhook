> Historical report. For current webhook-only invoice generation see [the integration guide](HOOKBRIDGE_FLOW.md).

# Webhook Testing Application — MVC refactor

Ledgerly remains a standalone customer, order and invoice application. The delivery system and webhook endpoints are reserved for a later integration.

## Where to find the code

| Location                                   | Purpose                                                                    |
| ------------------------------------------ | -------------------------------------------------------------------------- |
| frontend/src/views                         | Dashboard, record pages and forms                                          |
| frontend/src/components                    | Shared visual controls, tables and amount breakdowns                       |
| frontend/src/services, hooks, types, utils | HTTP client, React state, data contracts and formatting                    |
| services/order                             | Customer and order MVC backend on port 4001                                |
| services/invoice                           | Invoice, settings, payment and PDF backend on port 4002                    |
| shared                                     | SQLite helpers, business contracts, money calculations and HTTP middleware |
| tests                                      | Direct service test, REST workflow suite and Chromium workflow             |

Each backend has config, controllers, migrations, models, routes, services and validators. The former domain.ts files were split by responsibility. app.ts assembles the application. Each backend has a package manifest with launch commands. Dependency installation and compilation stay at the project root.

## Compatibility and verification

No database schema conversion or API path changes are required. The existing workspace databases returned 96 orders, 53 invoices and 12 customers after the MVC services restarted. The distribution excludes those databases.

- Clean installation, migrations and optional seed completed.
- ESLint and the TypeScript and Vite build passed.
- Vitest passed 21 tests across two files, including service behavior without HTTP, concurrency, rollback, invoice snapshots, payment and communication failures.
- Chromium completed the order-to-payment workflow with a PDF download.
- The compiled process check completed an order with invoicing offline and retrieved an invoice after a restart with orders offline.

See [setup](README.md), [architecture and integration points](ARCHITECTURE.md), [API](docs/API.md) and [SQLite schema](docs/DATABASE.md). The app remains local-only without authentication. Invoice generation requires a positive completed order and a manual request. Each order supports one invoice and full manual settlement.
