import type { Events } from "../../../shared/bridge.js";
import type { Store } from "../../../shared/db.js";
import { draft, calculate, check, now } from "../../../shared/model.js";
import type { OrderModel } from "../models/order.model.js";
import type { CustomerModel } from "../models/customer.model.js";
import { editDraft, transitionInput } from "../validators/order.validator.js";
const actions = {
  confirm: { from: ["DRAFT"], to: "CONFIRMED" },
  process: { from: ["CONFIRMED"], to: "PROCESSING" },
  complete: { from: ["PROCESSING"], to: "COMPLETED" },
  cancel: { from: ["DRAFT", "CONFIRMED", "PROCESSING"], to: "CANCELLED" },
};
export type OrderAction = keyof typeof actions;
export class OrderService {
  constructor(
    private transaction: Pick<Store, "write">,
    private readonly orders: OrderModel,
    private customers: CustomerModel,
    private hooks?: Events,
  ) {}
  list(query: Parameters<OrderModel["list"]>[0]) {
    return this.orders.list(query);
  }
  get(id: number) {
    return this.orders.get(id);
  }
  summary() {
    return this.orders.summary();
  }
  history(id: number) {
    return this.orders.history(id);
  }

  private mergeDraft(id: number, input: unknown) {
    const patch = editDraft.parse(input),
      old = this.orders.header(id);
    check(
      old.status === "DRAFT" && old.version === patch.version,
      "Only the latest draft can be edited. Refresh and try again.",
      409,
    );
    return draft.parse({
      customerId: patch.customerId ?? old.customerId,
      currency: patch.currency ?? old.currency,
      notes: patch.notes ?? old.notes,
      items: patch.items ?? this.orders.editableItems(id),
    });
  }
  save(input: unknown, id?: number) {
    return this.transaction.write(() => {
      const data = id ? this.mergeDraft(id, input) : draft.parse(input);
      this.customers.get(data.customerId);
      const key = this.orders.save(data, calculate(data.items), now(), id);
      this.orders.log(
        key,
        id ? "DRAFT" : null,
        "DRAFT",
        id ? "Draft updated" : "Order created",
      );
      return this.orders.get(key);
    });
  }
  transition(id: number, action: OrderAction, input: unknown) {
    const { version } = transitionInput.parse(input ?? {});
    const result = this.transaction.write(() => {
      const old = this.orders.header(id),
        { from, to } = actions[action];
      check(
        from.includes(String(old.status)) &&
          (!version || version === old.version),
        "Order changed or action unavailable",
        409,
      );
      this.orders.setStatus(id, to, now());
      this.orders.log(
        id,
        String(old.status),
        to,
        action === "process"
          ? "Processing started"
          : "Order " + to.toLowerCase(),
      );
      const order = this.orders.get(id);
      if (action === "complete") this.hooks?.complete(order);
      return order;
    });
    if (action === "complete") void this.hooks?.flush();
    return result;
  }
}
