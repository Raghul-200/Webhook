import type { Store } from "../../../shared/db.js";
import { completedOrder } from "../../../shared/bridge.js";
import type { filters, source } from "../../../shared/model.js";
import type { invoiceQuery } from "../validators/invoice.validator.js";
import type { z } from "zod";
import type { SQLOutputValue } from "node:sqlite";
export class InvoiceModel {
  constructor(private store: Store) {}
  settings() {
    return this.store.one("SELECT business FROM settings");
  }
  configure(business: string) {
    this.store.run("UPDATE settings SET business=?", business);
    return { business };
  }
  list(query: z.infer<typeof invoiceQuery>) {
    return this.store.list("invoices", query);
  }
  receivedOrder(orderId: number) {
    const row = this.store.all(
      "SELECT data FROM completed_orders WHERE orderId=?",
      orderId,
    )[0];
    if (!row) return;
    const result = completedOrder.safeParse(JSON.parse(String(row.data)));
    return result.success &&
      result.data.id === orderId &&
      result.data.customerId === result.data.customer.id
      ? result.data
      : undefined;
  }
  eligible({ page, limit }: Pick<z.infer<typeof filters>, "page" | "limit">) {
    // Older deliveries without a customer cannot be invoiced without a new snapshot.
    const from = ` FROM completed_orders c
      WHERE json_type(c.data, '$.customer')='object'
      AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.orderId=c.orderId)`;
    return {
      count: this.store.one("SELECT count(*) AS n" + from).n,
      rows: this.store.all(
        `SELECT c.orderId AS id,
        json_extract(c.data, '$.number') AS number,
        json_extract(c.data, '$.customer.name') AS name,
        json_extract(c.data, '$.currency') AS currency,
        json_extract(c.data, '$.total') AS total` +
          from +
          " ORDER BY c.orderId DESC LIMIT ? OFFSET ?",
        limit,
        (page - 1) * limit,
      ),
    };
  }
  summary() {
    return this.store.summary("invoice");
  }
  header(id: number) {
    return this.store.one("SELECT * FROM invoices WHERE id=?", id);
  }
  get(id: number) {
    return {
      header: this.header(id),
      items: this.store.all(
        "SELECT * FROM invoice_items WHERE invoiceId=? ORDER BY id",
        id,
      ),
      payments: this.store.all("SELECT * FROM payments WHERE invoiceId=?", id),
    };
  }
  detail(id: number) {
    const { header, items, payments } = this.get(id);
    return { ...header, items, payments };
  }
  byOrder(orderId: number) {
    return this.detail(
      Number(
        this.store.one("SELECT id FROM invoices WHERE orderId=?", orderId).id,
      ),
    );
  }
  exists(orderId: number) {
    return (
      this.store.all("SELECT id FROM invoices WHERE orderId=?", orderId)
        .length > 0
    );
  }
  history(id: number) {
    this.header(id);
    return this.store.all(
      "SELECT * FROM invoice_history WHERE invoiceId=? ORDER BY id",
      id,
    );
  }
  snapshot(o: z.infer<typeof source>, dueDate: string, createdAt: string) {
    const { name, email, address, phone } = o.customer;
    const { currency, subtotal, tax, discount, total, notes } = o;
    const id = this.store.insert("invoices", {
      orderId: o.id,
      orderNumber: o.number,
      dueDate,
      business: this.settings().business,
      name,
      email,
      address,
      phone,
      currency,
      subtotal,
      tax,
      discount,
      total,
      notes,
      status: "DRAFT",
      createdAt,
      updatedAt: createdAt,
    });
    this.store.lines("invoice", id, o.items);
    return id;
  }
  setStatus(
    id: number,
    status: string,
    issueDate: SQLOutputValue,
    dueDate: SQLOutputValue,
    at: string,
  ) {
    this.store.run(
      "UPDATE invoices SET status=?,issueDate=?,dueDate=?,updatedAt=? WHERE id=?",
      status,
      issueDate,
      dueDate,
      at,
      id,
    );
  }
  log(id: number, previous: string | null, status: string, message: string) {
    this.store.event("invoice", id, previous, status, message);
  }
}
