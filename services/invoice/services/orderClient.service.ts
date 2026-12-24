import { source, check, calculate, Fault } from "../../../shared/model.js";
import { z } from "zod";
export class OrderClient {
  constructor(
    private url: string,
    private timeout: number,
  ) {}
  async fetchOrder(k: number) {
    try {
      const r = await fetch(this.url + "/api/v1/orders/" + k, {
        signal: AbortSignal.timeout(this.timeout),
        redirect: "error",
      });
      if (r.status === 404) throw new Fault(404, "Order not found");
      check(r.ok, "Order service unavailable", 503);
      const parsed = z.object({ data: source }).safeParse(await r.json());
      check(parsed.success, "Invalid order response", 502);
      const o = parsed.data.data;
      check(
        o.id === k &&
          o.customer.id === o.customerId &&
          o.items.every((i) => i.orderId === k),
        "Order mismatch",
        502,
      );
      const t = calculate(o.items);
      check(
        t.items.every((i, j) => i.lineTotal === o.items[j].lineTotal) &&
          t.total === o.total &&
          t.tax === o.tax &&
          t.discount === o.discount &&
          t.subtotal === o.subtotal,
        "Invalid order amounts",
        502,
      );
      return o;
    } catch (e) {
      if (e instanceof Fault && e.status !== 400) throw e;
      if (e instanceof SyntaxError || e instanceof Fault)
        throw new Fault(502, "Invalid order data");
      throw new Fault(503, "Order service unavailable or timed out");
    }
  }
}
