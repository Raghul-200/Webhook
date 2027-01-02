// Test-only HookBridge transport. Neither service gets the other's address.
import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express from "express";
import request from "supertest";
import { orders } from "../services/order/app.js";
import { invoices } from "../services/invoice/app.js";

export async function setupRelay(
  orderPath: string,
  invoicePath: string,
  origin: string,
) {
  const relay = express();
  const secret = randomUUID();
  const server = relay.listen(0, "127.0.0.1");
  await once(server, "listening");
  const config = {
    HOOKBRIDGE_ENABLED: "true",
    HOOKBRIDGE_ALLOW_LOCAL_HTTP: "true",
    HOOKBRIDGE_URL:
      "http://127.0.0.1:" + (server.address() as AddressInfo).port,
    HOOKBRIDGE_API_KEY: randomUUID(),
  };
  const bill = invoices(invoicePath, origin, {
    ...config,
    HOOKBRIDGE_API_KEY: randomUUID(),
    HOOKBRIDGE_SIGNING_SECRET: secret,
    HB_DESTINATION_ID: randomUUID(),
  });
  relay.post(
    "/v1/events",
    express.json({ limit: "256kb" }),
    async (req, res) => {
      const eventId = randomUUID();
      if (req.body.event === "order.completed.v1" && bill.db.db.isOpen) {
        const id = randomUUID(),
          ts = Math.floor(Date.now() / 1000);
        const body = JSON.stringify({ ...req.body, eventId });
        const signature = createHmac("sha256", secret)
          .update(ts + "." + id + "." + body)
          .digest("hex");
        await request(bill.app)
          .post("/webhooks/invoices")
          .type("json")
          .set({
            "X-HookBridge-Delivery-Id": id,
            "X-HookBridge-Timestamp": String(ts),
            "X-HookBridge-Signature": signature,
          })
          .send(body)
          .expect(204);
      }
      res.status(202).json({ eventId, status: "accepted" });
    },
  );
  const order = orders(orderPath, origin, config);
  async function stop() {
    await order.hooks?.flush();
    await bill.hooks?.flush();
    server.close();
    server.closeAllConnections();
    if (order.db.db.isOpen) order.db.db.close();
    if (bill.db.db.isOpen) bill.db.db.close();
  }
  return { order, bill, stop };
}
