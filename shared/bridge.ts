import { bridge } from "#bridge";
import { source, check, calculate } from "./model.js";
import { z } from "zod";
import type { Store } from "./db.js";
export { outbox } from "#bridge";
export const completedOrder = source.extend({
  status: z.literal("COMPLETED"),
  total: source.shape.total.positive(),
});
export type CompletedOrder = z.infer<typeof completedOrder>;
export function validateAmounts(o: Omit<z.infer<typeof source>, "customer">) {
  const t = calculate(o.items);
  check(
    t.items.every(
      (i, j) =>
        i.lineTotal === o.items[j].lineTotal && o.items[j].orderId === o.id,
    ) &&
      t.total === o.total &&
      t.tax === o.tax &&
      t.discount === o.discount &&
      t.subtotal === o.subtotal,
    "Invalid order amounts",
    502,
  );
}
export function events(
  db: Store,
  service: "order" | "invoice",
  env?: NodeJS.ProcessEnv,
) {
  return bridge(
    db,
    service,
    (data) => {
      const o = completedOrder.parse(data);
      check(o.customer.id === o.customerId, "Order customer mismatch", 400);
      validateAmounts(o);
      return o;
    },
    env,
  );
}
export type Events = NonNullable<ReturnType<typeof events>>;
