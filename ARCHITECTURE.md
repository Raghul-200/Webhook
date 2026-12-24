# Ledgerly MVC architecture

The client reads and writes independent HTTP resources. React Router manages screens and list filters. A small request helper unwraps JSON and surfaces errors. The dashboard requests both summaries and recent orders separately. Counts span all currencies. Monetary cards use the selected currency. Pending means draft, confirmed or processing. Order value groups non-cancelled orders by creation day in UTC. Sparklines group current records by creation day over 14 days. The payments card sums paid invoices, which each have one full payment. Its sparkline groups by invoice creation, not settlement date.

## Following a request

The application uses MVC with a service layer. React renders the views. Express controllers return JSON or a PDF. Each backend has its own database and application process. Both share source code for common infrastructure.

| Layer          | Order example                                  | Responsibility                                                      |
| -------------- | ---------------------------------------------- | ------------------------------------------------------------------- |
| View           | frontend/src/views/Forms.tsx                   | Capture an order and render its estimate                            |
| Browser client | frontend/src/services/api.ts                   | Send JSON through the appropriate proxy                             |
| Route          | services/order/routes/order.routes.ts          | Bind POST /api/v1/orders to the create handler                      |
| Controller     | services/order/controllers/order.controller.ts | Extract request input and return HTTP 201                           |
| Service        | services/order/services/order.service.ts       | Check the customer, calculate totals and coordinate the transaction |
| Model          | services/order/models/order.model.ts           | Persist the order, lines and history and load the result            |

For each backend, server.ts starts the listener, config/env.ts validates configuration and app.ts wires models, services, controllers and routers together. Validators contain local input contracts. Shared Zod schemas and money calculations live in shared/model.ts. Models use shared/db.ts for prepared SQL, transactions and reusable list and reporting queries. Each migrations/schema.ts defines one database. Shared HTTP middleware handles errors, headers and request logging.

The invoice controller calls InvoiceService.create with an order ID and a due date. OrderClient.fetchOrder loads the source through the order REST API before the write transaction begins. InvoiceModel and PaymentModel share the invoice database connection. The invoice service coordinates payments and status changes so a failure rolls back both. The PDF renderer consumes stored data without querying either database.

## Future webhook integration

The order completion logic lives in OrderService.transition. A future integration can write a local outbox event in the same transaction. A separate invoice webhook controller can verify deliveries, deduplicate events and invoke InvoiceService.create with an explicit due date policy. Neither webhook endpoint nor publisher is active in this version.

## Consistency

Fixed line discounts apply once to quantity times unit price. Each tax rate uses basis points. Multiplication for tax uses BigInt with half-up rounding to the nearest minor unit. All supported currencies have two decimal places. Gross subtotal and total each have a ceiling of 10¹² minor units. Unknown fields including browser-supplied totals fail strict validation. Draft editing requires a version. Replacing items and adding history share the header transaction. Confirming from the editor saves a draft and then confirms its returned version. A failure between those requests can leave a recoverable draft.

Invoice creation performs one bounded GET on the order service before taking the invoice write lock. Zod checks the full shape. The service checks identity, ownership, item amounts and totals. A positive completed order is immutable. Contact details reflect the order response at fetch time. Creating a draft copies those details, items, totals and the current business name. Later issue, payment, export and cancellation all run locally. Draft due dates may be adjusted at issue. A paid invoice is terminal. A cancelled invoice blocks re-invoicing under the one-per-order rule.

## Failure handling

- Missing or malformed bodies, invalid dates and IDs, invalid contact fields, empty item arrays, non-positive or fractional quantities, excessive discounts, negative prices and out-of-range tax rates fail before persistence. Missing records return 404.
- Stale versions, illegal transitions and duplicate invoices return 409. A unique source-order constraint is the final safeguard. Generated numbers use database row IDs. An unexpected uniqueness violation rolls back and maps to 409.
- The upstream lookup distinguishes missing orders, invalid payloads and unavailability. Timeout and connectivity failures do not create invoices. There is no automatic retry. After an ambiguous write failure check history or query by order before retrying.
- Manual payments must exactly equal the positive invoice balance. A payment row, paid state and history commit together. Paid and cancelled documents reject further actions. No general invoice edit route exists.
- Failed writes roll back. SQLite errors including lock exhaustion return a generic 503. Opening or migrating an inaccessible database fails startup. A failed PDF render returns an error before attachment headers are sent because rendering is buffered. No stored state changes.
- Helmet, an explicit CORS origin, cross-site request checks, a 256 KiB JSON limit, 600 requests per minute per IP, bound SQL parameters and React text escaping reduce avoidable exposure. JSON request logs contain route templates, method, time and status. Clients never receive stack traces. The rate limit is process-local and reverse proxies may share one quota.

## Limits

Designed for a single trusted operator or small local workload. Synchronous SQLite operations can briefly block a service, especially on lock contention. Run one process per database. Large customer and invoice selectors load result pages in memory. Search uses SQLite's built-in case folding. Dates use UTC for due-date checks. The embedded Latin PDF font has limited coverage for other scripts. Printing uses browser print styles. No partial payments, refunds, currency conversion, payment provider, user accounts or tax-law guarantees are included.
