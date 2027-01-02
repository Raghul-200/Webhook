# REST reference

Both processes support GET /health returning `{"data":{"ok":true}}`. All paths below start with /api/v1. Send application/json. IDs are positive integers. Resource responses use a data envelope. Creation returns 201 and other successful operations return 200. List responses contain data.count and data.rows. History returns an array in event order. PDF responses use application/pdf with an attachment filename.

## Order API on port 4001

| Method and path           | Contract                                                                    |
| ------------------------- | --------------------------------------------------------------------------- |
| POST /customers           | Required name, email, phone and address                                     |
| GET /customers            | Search name, email or phone                                                 |
| GET /customers/:id        | Contact with id, createdAt and updatedAt                                    |
| PATCH /customers/:id      | Any subset of contact fields                                                |
| POST /orders              | Required customerId, currency, notes and 1–100 items                        |
| GET /orders               | Search order number or customer name. Also supports customerId and status   |
| GET /orders/:id           | Header, version, items and current customer                                 |
| PATCH /orders/:id         | Required version and any subset of creation fields. Items replace all lines |
| POST /orders/:id/confirm  | DRAFT → CONFIRMED                                                           |
| POST /orders/:id/process  | CONFIRMED → PROCESSING                                                      |
| POST /orders/:id/complete | PROCESSING → COMPLETED                                                      |
| POST /orders/:id/cancel   | DRAFT, CONFIRMED or PROCESSING → CANCELLED                                  |
| GET /orders/:id/history   | Changes with previous, status, description and createdAt                    |
| GET /summary              | Currency and status groups, daily data and recent events                    |

All order transitions accept an optional version for optimistic concurrency. Use GET /orders?customerId=1 for a customer's history. Amounts are integer minor units, taxRate is in basis points from 0 through 10000, and quantity is an integer from 1 through 100000. USD, EUR, GBP and INR are supported. Supply empty strings for unused notes and descriptions, and zeros for unused discounts and rates.

## Invoice API on port 4002

| Method and path                   | Contract                                                              |
| --------------------------------- | --------------------------------------------------------------------- |
| GET /invoices/eligible-orders | Delivered, uninvoiced orders with customer snapshots. Supports page and limit. |
| POST /invoices                    | orderId and dueDate in YYYY-MM-DD, today or later                     |
| GET /invoices                     | Search invoice number, order number or customer name. Supports status |
| GET /invoices/:id                 | Snapshot including items and payments                                 |
| GET /invoices/by-order/:orderId   | Same shape by source ID                                               |
| POST /invoices/:id/issue          | DRAFT → ISSUED. Optional dueDate override. Issue date becomes today   |
| POST /invoices/:id/record-payment | ISSUED → PAID. Required amount equals total                           |
| POST /invoices/:id/cancel         | DRAFT or ISSUED → CANCELLED                                           |
| GET /invoices/:id/pdf             | Download any stored invoice with current status                       |
| GET /invoices/:id/history         | Ordered lifecycle events                                              |
| GET /settings                     | Business name                                                         |
| PATCH /settings                   | Required business string, up to 100 characters                        |
| GET /summary                      | Currency and status groups, daily data and recent events              |

Both services accept q, page (default 1), limit (default 10, maximum 100), from and to on collection lists. Date bounds are inclusive UTC creation dates. Lists sort newest ID first. Supply exact uppercase statuses. Example empty response for GET /orders?q=unknown&page=1 is `{"data":{"count":0,"rows":[]}}`. Example settings response is `{"data":{"business":"My Business"}}`.

## Reproducible workflow

On fresh databases, with both services running, execute these Bash commands. Substitute returned IDs on nonempty databases. The first line item costs 20.00 before a 1.00 discount and 10% tax. The second costs 5.00.

```bash
o=http://127.0.0.1:4001/api/v1
b=http://127.0.0.1:4002/api/v1
curl --json '{"name":"Mira Lane","email":"mira@example.com","phone":"+1 202 555 0100","address":"10 Lake Road"}' "$o/customers"
curl --json '{"customerId":1,"currency":"USD","notes":"","items":[{"name":"Binder","description":"","quantity":2,"unitPrice":1000,"discount":100,"taxRate":1000},{"name":"Paper","description":"","quantity":1,"unitPrice":500,"discount":0,"taxRate":0}]}' "$o/orders"
curl --json '{"version":1}' "$o/orders/1/confirm"
curl --json '{}' "$o/orders/1/process"
curl --json '{}' "$o/orders/1/complete"

# Wait for the webhook to create the draft. Use the returned invoice ID below.
curl "$b/invoices/by-order/1"
curl --json '{}' "$b/invoices/1/issue"
curl -f "$b/invoices/1/pdf" -o invoice.pdf
curl --json '{"amount":2590}' "$b/invoices/1/record-payment"
curl "$b/invoices/1/history"
```

The resulting invoice has subtotal 2500, discount 100, tax 190, total 2590 and status PAID. A duplicate request returns HTTP 409 with `{"error":"This order already has an invoice"}`.

## Error contract

400 covers invalid JSON, fields, IDs, payments and dates. 403 rejects disallowed cross-site browser requests. 404 covers unknown endpoints and missing records. 409 covers conflicts including illegal transitions. 413 is the request size limit and 429 is rate limiting. 500 is an unexpected application error. A missing completion webhook or legacy snapshot without customer details returns 409. Storage failures return 503. The app uses a single error string and does not expose traces.
