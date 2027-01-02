// Test-only loopback transport. Only the two application SQLite files are durable.
import { test, expect, beforeEach, afterEach } from "vitest";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { once } from "node:events";
import express from "express";
import request from "supertest";
import { orders } from "../services/order/app.ts";
import { invoices } from "../services/invoice/app.ts";
import { gateway } from "./gateway.ts";
import { client } from "../integration/runtime.mjs";

const secret = randomUUID(),
  previous = randomUUID(),
  origin = "http://localhost";
const customers = "/api/v1/customers",
  ordersPath = "/api/v1/orders",
  bills = "/api/v1/invoices";
const manual = { orderId: 1, dueDate: "2099-01-01" };
let dir, order, bill, api, config, billing, attempts, accepted, mode, servers;
async function listen(app) {
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}
function openInvoice() {
  bill = invoices(dir + "/i.db", origin, billing);
  api = request(gateway(order.app, bill.app));
}
beforeEach(async () => {
  dir = mkdtempSync(tmpdir() + "/ledgerly-hooks-");
  attempts = [];
  accepted = new Map();
  servers = [];
  mode = "";
  const mock = express();
  mock.post(
    "/v1/events",
    express.text({ type: "application/json", limit: "256kb" }),
    (req, res) => {
      const key = req.get("idempotency-key"),
        body = req.body;
      attempts.push({ key, body, auth: req.get("authorization") });
      if (mode === "down") return res.sendStatus(503);
      if (mode === "reject") return res.sendStatus(401);
      if (mode === "busy")
        return res.status(503).set("Retry-After", "61").end();
      if (accepted.has(key) && accepted.get(key).body !== body)
        return res.sendStatus(409);
      if (!accepted.has(key))
        accepted.set(key, { body, eventId: "evt" + (accepted.size + 1) });
      if (mode === "lost" && attempts.length === 1) return res.destroy();
      if (mode === "malformed") return res.status(202).json({});
      res
        .status(202)
        .json({ eventId: accepted.get(key).eventId, status: "accepted" });
    },
  );
  mock.post("/v1/deliveries/d1/replay", (req, res) =>
    res.status(202).json({
      deliveryId: "replay",
      eventId: accepted.values().next().value.eventId,
      status: "accepted",
    }),
  );
  config = {
    HOOKBRIDGE_ENABLED: "true",
    HOOKBRIDGE_ALLOW_LOCAL_HTTP: "true",
    HOOKBRIDGE_URL: await listen(mock),
    HOOKBRIDGE_API_KEY: randomUUID(),
  };
  billing = {
    ...config,
    HOOKBRIDGE_API_KEY: randomUUID(),
    HB_DESTINATION_ID: randomUUID(),
    HOOKBRIDGE_SIGNING_SECRET: secret,
    HOOKBRIDGE_PREVIOUS_SECRET: previous,
  };
  order = orders(dir + "/o.db", origin, config);
  openInvoice();
});
afterEach(async () => {
  await Promise.all([order.hooks.flush(), bill.hooks.flush()]);
  for (const s of servers) {
    s.close();
    s.closeAllConnections();
  }
  order.db.db.close();
  bill.db.db.close();
  rmSync(dir, { recursive: true });
});
async function complete(status = 200) {
  await api
    .post(customers)
    .send({
      name: "Buyer",
      address: "Road",
      phone: "1234567890",
      email: "buyer@example.org",
    })
    .expect(201);
  await api
    .post(ordersPath)
    .send({
      customerId: 1,
      notes: "",
      currency: "INR",
      items: [
        {
          name: "Pen",
          description: "",
          quantity: 1,
          unitPrice: 123,
          discount: 0,
          taxRate: 0,
        },
      ],
    })
    .expect(201);
  for (const a of ["confirm", "process", "complete"])
    await api
      .post(ordersPath + "/1/" + a)
      .expect(a === "complete" ? status : 200);
  await order.hooks.flush();
}
function event() {
  const { body, eventId } = accepted.values().next().value;
  return { ...JSON.parse(body), eventId };
}
function deliver({
  path = "/webhooks/orders",
  id = "d1",
  key = secret,
  age = 0,
  payload = event(),
  suffix = "",
} = {}) {
  const body = JSON.stringify(payload, null, 2);
  const ts = Math.floor(Date.now() / 1000) - age;
  const signature = createHmac("sha256", key)
    .update(ts + "." + id + "." + body)
    .digest("hex");
  return request(bill.app)
    .post(path)
    .type("json")
    .set({
      "X-HookBridge-Delivery-Id": id,
      "X-HookBridge-Timestamp": String(ts),
      "X-HookBridge-Signature": signature,
    })
    .send(body + suffix);
}
test("prove ownership only for the configured Invoice destination", async () => {
  const challenge = {
    type: "hookbridge.challenge",
    challengeId: randomUUID(),
    nonce: randomBytes(32).toString("base64url"),
    destinationId: billing.HB_DESTINATION_ID,
  };
  const post = (body) =>
    request(bill.app).post("/webhooks/invoices").send(body);
  const proof = createHmac("sha256", secret)
    .update(`verify.${challenge.challengeId}.${challenge.nonce}`)
    .digest("hex");
  await post(challenge).expect(200).expect("X-HookBridge-Proof", proof);
  for (const invalid of [
    { destinationId: randomUUID() },
    { nonce: "short" },
    { challengeId: "" },
    { type: "order.completed.v1" },
  ]) {
    const response = await post({ ...challenge, ...invalid }).expect(400);
    expect(response.headers["x-hookbridge-proof"]).toBeUndefined();
  }
  expect(bill.db.all("SELECT * FROM completed_orders")).toHaveLength(0);
  expect(attempts).toHaveLength(0);
});
test("Invoice dashboard path requires a valid signed order", async () => {
  await complete();
  const path = "/webhooks/invoices";
  await deliver({ path, key: randomUUID() }).expect(401);
  await deliver({ path }).expect(204);
  expect(bill.db.all("SELECT * FROM completed_orders")).toHaveLength(1);
});
test("real SDK through test gateway, lost receipt, concurrent deliveries, automatic invoice, payment and signed replay after restart", async () => {
  mode = "lost";
  await complete();
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);
  expect(attempts[0].auth).toBe("Bearer " + config.HOOKBRIDGE_API_KEY);
  expect(event()).toMatchObject({
    event: "order.completed.v1",
    data: { id: 1, total: 123 },
  });
  expect(event().data.customer).toMatchObject({ id: 1, name: "Buyer" });
  expect(order.db.one("SELECT * FROM publications")).toMatchObject({
    status: "accepted",
    eventId: "evt1",
    idempotencyKey: attempts[0].key,
  });
  await Promise.all([
    deliver().expect(204),
    deliver({ key: previous }).expect(204),
  ]);
  expect(bill.db.all("SELECT * FROM completed_orders")).toHaveLength(1);
  expect(bill.db.all("SELECT * FROM invoices")).toHaveLength(1);
  await api
    .patch(customers + "/1")
    .send({ name: "Current" })
    .expect(200);
  const draft = (await api.get(bills + "/by-order/1").expect(200)).body.data;
  expect(draft).toMatchObject({
    name: "Buyer",
    status: "DRAFT",
    total: 123,
    orderId: 1,
  });
  expect(draft.dueDate).toBe(
    new Date(Date.parse(draft.createdAt) + 30 * 86400000)
      .toISOString()
      .slice(0, 10),
  );
  await api.post(bills).send(manual).expect(409);
  await bill.hooks.flush();
  expect(attempts[2].auth).toBe("Bearer " + billing.HOOKBRIDGE_API_KEY);
  expect(JSON.parse(attempts[2].body)).toEqual({
    event: "invoice.generated.v1",
    data: { orderId: 1, invoiceId: 1, total: 123, currency: "INR" },
    correlationId: event().correlationId,
    causationId: "evt1",
  });
  await api.post(bills + "/1/issue").expect(200);
  await api
    .post(bills + "/1/record-payment")
    .send({ amount: 123 })
    .expect(200);
  bill.db.db.close();
  openInvoice();
  const replay = await client(
    {
      ...config,
      HOOKBRIDGE_ADMIN_TOKEN: randomUUID(),
      HOOKBRIDGE_PROJECT_ID: "test",
    },
    true,
  ).replayDelivery("d1", "test replay", randomUUID());
  expect(replay.eventId).toBe(event().eventId);
  await deliver({ id: replay.deliveryId }).expect(204);
  expect(bill.db.all("SELECT * FROM payments")).toHaveLength(1);
  expect(attempts).toHaveLength(3);
});
test("only signed echoes of accepted invoice publications are acknowledged without further writes", async () => {
  await complete();
  await deliver().expect(204);
  await bill.hooks.flush();
  const { body, eventId } = [...accepted.values()][1];
  const payload = { ...JSON.parse(body), eventId };
  const path = "/webhooks/invoices";
  await deliver({ path, payload, key: randomUUID() }).expect(401);
  for (const change of [
    { eventId: "wrong" },
    { correlationId: "wrong" },
    { causationId: "wrong" },
    { data: { ...payload.data, total: 999 } },
  ])
    await deliver({ path, payload: { ...payload, ...change } }).expect(503);
  for (const id of ["echo", "replay"])
    await deliver({ path, payload, id }).expect(204);
  await bill.hooks.flush();
  expect(attempts).toHaveLength(2);
  for (const table of ["invoices", "invoice_history", "publications"])
    expect(bill.db.all("SELECT * FROM " + table)).toHaveLength(1);
});
test("late deliveries gate drafts, roll back on storage failure and tolerate lost 204", async () => {
  await complete();
  await api.post(bills).send(manual).expect(409);
  expect(bill.db.all("SELECT * FROM invoices")).toHaveLength(0);
  bill.db.db.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON publications BEGIN SELECT RAISE(ABORT,'fail'); END",
  );
  await deliver().expect(503);
  expect(bill.db.all("SELECT * FROM completed_orders")).toHaveLength(0);
  expect(bill.db.all("SELECT * FROM invoices")).toHaveLength(0);
  expect(bill.db.all("SELECT * FROM invoice_history")).toHaveLength(0);
  bill.db.db.exec("DROP TRIGGER fail");
  await deliver().expect(204);
  await deliver().expect(204);
  expect(bill.db.all("SELECT * FROM invoices")).toHaveLength(1);
  await bill.hooks.flush();
  expect(attempts).toHaveLength(2);
});
test("reject signed events with missing or mismatched customer data", async () => {
  await complete();
  const payload = event();
  payload.data.customer.id++;
  await deliver({ payload }).expect(503);
  delete payload.data.customer;
  await deliver({ payload }).expect(503);
  await api.post(bills).send(manual).expect(409);
});
test("signed raw body, freshness and business validation", async () => {
  await complete();
  for (const bad of [{ age: 360 }, { key: randomUUID() }, { suffix: " " }])
    await deliver(bad).expect(401);
  await deliver({ payload: { ...event(), event: "unexpected" } }).expect(503);
  await deliver({
    payload: { ...event(), data: { ...event().data, total: 9 } },
  }).expect(503);
  expect(bill.db.all("SELECT * FROM completed_orders")).toHaveLength(0);
});
test.each([
  ["malformed", "unknown"],
  ["reject", "failed"],
  ["busy", "unknown"],
])(
  "recover %s with identical publication after restart",
  async (failure, status) => {
    mode = failure;
    await complete();
    expect(order.db.one("SELECT * FROM publications")).toMatchObject({
      status,
      eventId: null,
    });
    order.db.db.close();
    mode = "";
    order = orders(dir + "/o.db", origin, config);
    await order.hooks.recover(1);
    expect(attempts[1]).toEqual(attempts[0]);
    expect(accepted.size).toBe(1);
    expect(order.db.one("SELECT * FROM publications").eventId).toBe("evt1");
    expect(order.db.all("SELECT * FROM order_history")).toHaveLength(4);
  },
);
test("publication insert failure rolls back completion", async () => {
  order.db.db.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON publications BEGIN SELECT RAISE(ABORT,'fail'); END",
  );
  await complete(503);
  expect(order.db.one("SELECT status FROM orders").status).toBe("PROCESSING");
  expect(attempts).toHaveLength(0);
});
test("reject missing credentials and production HTTP", () => {
  expect(() => client({ ...config, HOOKBRIDGE_API_KEY: "" })).toThrow(
    /API_KEY/,
  );
  expect(() => client({ ...config, NODE_ENV: "production" })).toThrow(
    /LOCAL_HTTP/,
  );
});
test("exhaust SDK retries once and leave the committed order unresolved", async () => {
  mode = "down";
  await complete();
  expect(attempts).toHaveLength(4);
  expect(
    attempts.every(
      (a) => a.key === attempts[0].key && a.body === attempts[0].body,
    ),
  ).toBe(true);
  expect(order.db.one("SELECT status FROM publications").status).toBe(
    "unknown",
  );
  expect(order.db.one("SELECT status FROM orders").status).toBe("COMPLETED");
}, 10000);

test("admin setup pauses, resumes once and reads backend monitoring pages", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { fileURLToPath } = await import("node:url");
  const admin = express();
  const calls = [];
  admin.use(express.json(), (req, res, next) => {
    calls.push(req.path);
    next();
  });
  const p = "/v1/projects/testing";
  admin.post(p + "/event-types", (req, res) =>
    res.status(201).json({ eventTypeId: req.body.name }),
  );
  admin.post(p + "/destinations", (req, res) =>
    res.status(201).json({ destinationId: "dest" }),
  );
  admin.post(p + "/destinations/dest/verify", (req, res) =>
    res.status(202).json({ destinationId: "dest", status: "pending" }),
  );
  admin.post(p + "/subscriptions", (req, res) =>
    res.status(201).json({ subscriptionId: "sub" }),
  );
  admin.get(p + "/workflows", (req, res) => res.json({ items: [] }));
  admin.post(p + "/workflows", (req, res) =>
    res.status(201).json({ workflowId: "wf" }),
  );
  admin.post(p + "/workflows/wf/publish", (req, res) =>
    res.json({ workflowId: "wf", version: 1 }),
  );
  admin.get(p + "/workflow-instances", (req, res) =>
    res.json({ items: [{ instanceId: "i", status: "open" }] }),
  );
  admin.get(p + "/workflow-instances/i", (req, res) =>
    res.json({ instanceId: "i", status: "complete" }),
  );
  admin.get("/v1/health/live", (req, res) => res.sendStatus(204));
  admin.get("/v1/events/e", (req, res) =>
    res.json({ eventId: "e", status: "accepted" }),
  );
  admin.get("/v1/deliveries", (req, res) =>
    res.json({ items: [{ deliveryId: "d", status: "acknowledged" }] }),
  );
  admin.get("/v1/deliveries/d/attempts", (req, res) =>
    res.json({ items: [{ attemptId: "a", httpStatus: 204 }] }),
  );
  const env = {
    ...config,
    HOOKBRIDGE_ADMIN_TOKEN: randomUUID(),
    HOOKBRIDGE_URL: await listen(admin),
    HOOKBRIDGE_PROJECT_ID: "testing",
    ORDER_SERVICE_ID: "order",
    INVOICE_SERVICE_ID: "invoice",
    INVOICE_DESTINATION_URL: "https://example.org/webhooks/orders",
  };
  const cli = async (...args) =>
    (
      await promisify(execFile)(
        process.execPath,
        [
          "--import",
          import.meta.resolve("tsx"),
          fileURLToPath(new URL("../scripts/hookbridge.mjs", import.meta.url)),
          ...args,
        ],
        { cwd: dir, env },
      )
    ).stdout;
  expect(await cli("setup")).toContain("Pending ownership");
  expect(calls).not.toContain(p + "/subscriptions");
  await cli("setup", "dest");
  await cli("setup", "dest");
  expect(calls.filter((c) => c === p + "/subscriptions")).toHaveLength(1);
  expect(calls.filter((c) => c === p + "/workflows/wf/publish")).toHaveLength(
    1,
  );
  expect(await cli("monitor", "order", "e")).toContain("httpStatus");
  expect(await cli("workflows", "corr")).toContain("complete");
}, 10000);

test("resume pending completion after restart and recover a lost receipt write", async () => {
  // Suppress the post-commit drain to model termination at that boundary.
  order.hooks.flush = async () => {};
  await complete();
  expect(attempts).toHaveLength(0);
  expect(order.db.one("SELECT status FROM publications").status).toBe(
    "pending",
  );
  order.db.db.close();
  order = orders(dir + "/o.db", origin, config);
  order.db.db.exec(
    "CREATE TRIGGER fail BEFORE UPDATE OF eventId ON publications BEGIN SELECT RAISE(ABORT,'fail'); END",
  );
  await order.hooks.flush();
  expect(accepted.size).toBe(1);
  expect(order.db.one("SELECT status FROM publications").status).toBe(
    "unknown",
  );
  order.db.db.exec("DROP TRIGGER fail");
  await order.hooks.recover(1);
  expect(attempts[1]).toEqual(attempts[0]);
  expect(order.db.one("SELECT eventId FROM publications").eventId).toBe("evt1");
});

test("failed downstream publication survives restart without regenerating the invoice", async () => {
  await complete();
  mode = "reject";
  await deliver().expect(204);
  await bill.hooks.flush();
  expect(bill.db.one("SELECT status FROM publications").status).toBe("failed");
  bill.db.db.close();
  openInvoice();
  mode = "";
  await bill.hooks.recover(1);
  expect(attempts[1]).toEqual(attempts[2]);
  expect(bill.db.all("SELECT * FROM invoices")).toHaveLength(1);
  expect(bill.db.one("SELECT eventId FROM publications").eventId).toBe("evt2");
});
