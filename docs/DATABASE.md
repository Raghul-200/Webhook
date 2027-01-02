# SQLite storage

The service-specific migrations/schema.ts files and shared/db.ts contain the executable schema. Migrations run under BEGIN IMMEDIATE and advance PRAGMA user_version only on success. Append migration strings in order. application_id identifies the owning service (4001 or 4002), independent of configured network ports. Never point both services at one file.

Node 24's built-in node:sqlite supplies prepared statements, transactions and strict tables without a separately compiled driver. Its synchronous interface keeps short transactions easy to audit. It blocks that service's event loop during queries and busy waits. Use local disks and modest data volumes. WAL allows readers during writes, foreign_keys is enabled and busy_timeout waits up to 3000 ms for locks. A single writer owns a transaction at a time. No network operation runs inside a write transaction.

## orders.db

| Table         | Columns and relationships                                                          |
| ------------- | ---------------------------------------------------------------------------------- |
| customers     | id PK, name, email, phone, address, createdAt, updatedAt                           |
| orders        | id PK, number unique, customerId FK → customers, status, version, financial fields |
| order_items   | id PK, orderId FK → orders, line fields                                            |
| order_history | id PK, orderId FK → orders, event fields                                           |

A customer has many orders. The customerId and id index supports history retrieval. Draft edits check version inside the transaction, update the header, replace the items and append a history row. Status changes increment version and append history atomically. Contact changes are independent and appear on subsequent order reads.

## invoices.db

| Table           | Columns and relationships                                                                                                              |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| settings        | Single row with id 1 and business                                                                                                      |
| invoices        | id PK, number unique, orderId unique, orderNumber, business, name, email, phone, address, issueDate, dueDate, status, financial fields |
| invoice_items   | id PK, invoiceId FK → invoices, line fields                                                                                            |
| invoice_history | id PK, invoiceId FK → invoices, event fields                                                                                           |
| payments        | id PK, invoiceId unique FK → invoices, positive amount, createdAt                                                                      |

The source order reference has no cross-database foreign key. The invoice header, copied lines and first event share a transaction. Payment, status and event share another. Issue date stays null until issue and cannot exceed due date. Settings changes affect future snapshots.

## Common constraints

- Integer primary keys identify all rows. Document numbers are stored generated columns derived from SQLite AUTOINCREMENT keys, prefixed ORD- or INV- and padded to at least five digits. Allocation requires no application-side counter read.
- Financial columns are currency, subtotal, discount, tax, total, notes, createdAt and updatedAt. Total equals subtotal minus discount plus tax. Line columns are name, description, quantity, unitPrice, discount, taxRate and lineTotal. CHECK constraints bound amounts, quantities, discounts, statuses and rates. All business fields are required except issueDate and the initial previous status.
- Event fields are previous, status, description and createdAt. Update and delete triggers protect both append-only history tables. Indexes cover line and history parent IDs, status with document ID, and UTC creation date. Search substrings can require a scan.
- Stop both services before offline backups. Keep each database with its WAL and shared memory files if present, or use SQLite's online backup facility for each file. Restore a consistent pair to avoid orphaned references.

## HookBridge migration 2

Both services append a STRICT publications table. Its integer id is the local recovery handle. A unique (event, orderId) pair identifies one domain fact and a unique idempotencyKey identifies its publication. The row stores serialized data, correlationId, optional causationId, creation and last-attempt timestamps, status, optional backend eventId and redacted failure. Local history and publication share the write transaction. Network I/O follows commit.

Invoice also adds completed_orders, keyed by orderId with unique eventId, correlationId, validated data and processedAt. This row doubles as the durable inbox and the source snapshot. Retain it across restarts and replays. Restore paired databases consistently and isolate different test datasets in separate projects and destinations. Reusing order IDs after resetting only one service can associate an old snapshot with a different order. No automatic deletion, historical backfill or downgrade migration is included.
