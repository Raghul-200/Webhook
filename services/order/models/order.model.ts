import type { Store } from "../../../shared/db.js";
import type { calculate, draft } from "../../../shared/model.js";
import type { orderQuery } from "../validators/order.validator.js";
import type { z } from "zod";
import type { CustomerModel } from "./customer.model.js";
export class OrderModel {
  constructor(
    private store: Store,
    private customers: CustomerModel,
  ) {}
  list(query: z.infer<typeof orderQuery>) {
    return this.store.list("orders", query);
  }
  summary() {
    return this.store.summary("order");
  }
  header(id: number) {
    return this.store.one("SELECT * FROM orders WHERE id=?", id);
  }
  get(id: number) {
    const order = this.header(id);
    return {
      ...order,
      id,
      customer: this.customers.get(Number(order.customerId)),
      items: this.store.all(
        "SELECT * FROM order_items WHERE orderId=? ORDER BY id",
        id,
      ),
    };
  }
  history(id: number) {
    this.header(id);
    return this.store.all(
      "SELECT * FROM order_history WHERE orderId=? ORDER BY id",
      id,
    );
  }
  editableItems(id: number) {
    return this.store.all(
      "SELECT name,description,quantity,unitPrice,discount,taxRate FROM order_items WHERE orderId=? ORDER BY id",
      id,
    );
  }
  save(
    { customerId, currency, notes }: z.infer<typeof draft>,
    { items, ...totals }: ReturnType<typeof calculate>,
    updatedAt: string,
    id?: number,
  ) {
    if (id) {
      this.store.run(
        "UPDATE orders SET customerId=?,currency=?,notes=?,subtotal=?,discount=?,tax=?,total=?,updatedAt=?,version=version+1 WHERE id=?",
        customerId,
        currency,
        notes,
        totals.subtotal,
        totals.discount,
        totals.tax,
        totals.total,
        updatedAt,
        id,
      );
      this.store.run("DELETE FROM order_items WHERE orderId=?", id);
    } else
      id = this.store.insert("orders", {
        customerId,
        currency,
        notes,
        ...totals,
        status: "DRAFT",
        createdAt: updatedAt,
        updatedAt,
      });
    this.store.lines("order", id, items);
    return id;
  }
  setStatus(id: number, status: string, at: string) {
    this.store.run(
      "UPDATE orders SET status=?,updatedAt=?,version=version+1 WHERE id=?",
      status,
      at,
      id,
    );
  }
  log(id: number, previous: string | null, status: string, message: string) {
    this.store.event("order", id, previous, status, message);
  }
}
