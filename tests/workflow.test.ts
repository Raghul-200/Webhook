import { test, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { orders } from "../services/order/app.js";
import { invoices } from "../services/invoice/app.js";
import { calculate, now } from "../shared/model.js";
const origin = "http://localhost:5173",
  c = "/api/v1/customers",
  o = "/api/v1/orders",
  b = "/api/v1/invoices";
const contact = {
  name: "Example",
  phone: "1234567890",
  email: "test@example.com",
  address: "Test Road",
};
const line = {
  name: "Pen",
  description: "",
  unitPrice: 105,
  quantity: 2,
  discount: 5,
  taxRate: 1000,
};
const draft = {
  customerId: 1,
  items: [line, { ...line, taxRate: 0 }],
  notes: "Thank you",
  currency: "USD",
};
const input = { orderId: 1, dueDate: now().slice(0, 10) };
let dir: string,
  order: ReturnType<typeof orders>,
  bill: ReturnType<typeof invoices>,
  server: Server;
async function start(handler?: RequestListener, timeout = 2000) {
  order = orders(join(dir, "o.db"), origin);
  server = createServer(handler || order.app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  bill = invoices(
    join(dir, "b.db"),
    origin,
    "http://127.0.0.1:" + (server.address() as AddressInfo).port,
    timeout,
  );
}
function stop() {
  server.close();
  server.closeAllConnections();
  order.db.db.close();
  bill.db.db.close();
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "ledger-"));
  await start();
});
afterEach(() => {
  stop();
  rmSync(dir, { recursive: true });
});
const O = () => request(order.app),
  B = () => request(bill.app);
async function create() {
  await O().post(c).send(contact).expect(201);
  const res = await O().post(o).send(draft).expect(201);
  expect(res.body.data.total).toBe(431);
}
async function complete() {
  await create();
  for (const a of ["confirm", "process", "complete"])
    await O()
      .post(o + "/1/" + a)
      .expect(200);
}
test("rounds half up per line after discounts", () => {
  expect(calculate(draft.items)).toMatchObject({
    subtotal: 420,
    tax: 21,
    total: 431,
    discount: 10,
  });
});
test("validates customer and missing customer", async () => {
  await O()
    .post(c)
    .send({ ...contact, email: "bad" })
    .expect(400);
  await O()
    .post(c)
    .send({ ...contact, phone: "-----" })
    .expect(400);
  await O().post(o).send(draft).expect(404);
  await O()
    .post(o)
    .send({ ...draft, total: 1 })
    .expect(400);
  await O()
    .post(o)
    .send({ ...draft, items: [] })
    .expect(400);
  await O()
    .get(o + "/bad")
    .expect(400);
  await O().post(o).type("json").send("{").expect(400);
});
test.each([
  { quantity: 0 },
  { quantity: -1 },
  { discount: 211 },
  { unitPrice: -2 },
  { unitPrice: 2.5 },
  { taxRate: 10001 },
])("rejects invalid line %o", async (change) => {
  await O().post(c).send(contact);
  await O()
    .post(o)
    .send({ ...draft, items: [{ ...line, ...change }] })
    .expect(400);
});
test("draft version protects racing edits and cancellation freezes order", async () => {
  await create();
  const runs = await Promise.all(
    ["a", "b"].map((notes) =>
      O()
        .patch(o + "/1")
        .send({ notes, version: 1 }),
    ),
  );
  expect(runs.map((r) => r.status).sort()).toEqual([200, 409]);
  await O()
    .post(o + "/1/complete")
    .expect(409);
  await O()
    .post(o + "/1/confirm")
    .send({ version: 1 })
    .expect(409);
  await O()
    .post(o + "/1/cancel")
    .expect(200);
  await O()
    .patch(o + "/1")
    .send({ notes: "x", version: 3 })
    .expect(409);
  await O()
    .post(o + "/1/confirm")
    .expect(409);
  expect((await O().get(o + "/1/history")).body.data).toHaveLength(3);
  expect(
    (await O().get(o + "?status=CANCELLED&customerId=1&q=Exam")).body.data
      .count,
  ).toBe(1);
});
test("history write failure rolls back header and items", async () => {
  await O().post(c).send(contact);
  order.db.db.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON order_history BEGIN SELECT RAISE(ABORT,'test'); END;",
  );
  await O().post(o).send(draft).expect(503);
  for (const t of ["orders", "order_items"])
    expect(order.db.all("SELECT * FROM " + t)).toHaveLength(0);
});
test("missing, draft and invalid invoice input", async () => {
  await B().post(b).send(input).expect(404);
  await create();
  await B().post(b).send(input).expect(409);
  await B()
    .post(b)
    .send({ ...input, dueDate: "2020-01-01" })
    .expect(400);
  await B()
    .post(b)
    .send({ ...input, total: 1 })
    .expect(400);
});
test("only one concurrent creation succeeds, including after cancellation", async () => {
  await complete();
  const results = await Promise.all(
    Array.from({ length: 5 }, () => B().post(b).send(input)),
  );
  expect(results.map((r) => r.status).sort()).toEqual([
    201, 409, 409, 409, 409,
  ]);
  await B()
    .post(b + "/1/cancel")
    .expect(200);
  await B()
    .post(b + "/1/record-payment")
    .send({ amount: 431 })
    .expect(409);
  await B().post(b).send(input).expect(409);
});
test("full workflow, snapshot isolation, PDF, payment and reboot", async () => {
  await complete();
  await O()
    .patch(o + "/1")
    .send({ version: 4, notes: "bad" })
    .expect(409);
  await B().post(b).send(input).expect(201);
  await O()
    .patch(c + "/1")
    .send({ name: "Changed" })
    .expect(200);
  await B()
    .post(b + "/1/issue")
    .expect(200);
  await B()
    .patch(b + "/1")
    .send({ notes: "bad" })
    .expect(404);
  const pdf = await B()
    .get(b + "/1/pdf")
    .expect(200)
    .expect("Content-Type", /pdf/);
  expect(pdf.body.toString("ascii", 0, 4)).toBe("%PDF");
  await B()
    .post(b + "/1/record-payment")
    .send({ amount: 1 })
    .expect(400);
  await B()
    .post(b + "/1/record-payment")
    .send({ amount: 431 })
    .expect(200);
  await B()
    .post(b + "/1/record-payment")
    .send({ amount: 431 })
    .expect(409);
  stop();
  await start();
  expect((await O().get(o + "/1")).body.data.customer.name).toBe("Changed");
  server.close();
  server.closeAllConnections();
  expect((await B().get(b + "/by-order/1")).body.data).toMatchObject({
    name: "Example",
    status: "PAID",
    payments: [{ amount: 431 }],
  });
  expect((await B().get(b + "/1/history")).body.data).toHaveLength(3);
  await B()
    .get(b + "/1/pdf")
    .expect(200);
});
test("unreachable upstream leaves no invoice", async () => {
  server.close();
  await B().post(b).send(input).expect(503);
  expect((await B().get(b)).body.data.count).toBe(0);
});
test("malformed upstream response", async () => {
  stop();
  await start((_, r) => r.end('{"data":{}}'));
  await B().post(b).send(input).expect(502);
});
test("upstream timeout", async () => {
  stop();
  await start(() => {}, 50);
  await B().post(b).send(input).expect(503);
});
test("database writer contention returns 503 without partial records", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const blocker = new DatabaseSync(join(dir, "o.db"));
  order.db.db.exec("PRAGMA busy_timeout=10");
  try {
    blocker.exec("BEGIN IMMEDIATE");
    await O().post(c).send(contact).expect(503);
    expect((await O().get(c)).body.data.count).toBe(0);
  } finally {
    blocker.close();
  }
});
test("order service functions with invoice database closed", async () => {
  bill.db.db.close();
  try {
    await complete();
    expect((await O().get("/api/v1/summary")).body.data.groups[0].n).toBe(1);
  } finally {
    bill = invoices(join(dir, "b.db"), origin, "http://localhost", 500);
  }
});
test("business name is snapshotted and duplicate payment is atomic", async () => {
  await complete();
  await B().patch("/api/v1/settings").send({ business: "One" }).expect(200);
  await B().post(b).send(input).expect(201);
  await B().patch("/api/v1/settings").send({ business: "Two" }).expect(200);
  await B()
    .post(b + "/1/issue")
    .send({ dueDate: "2099-01-01" })
    .expect(200);
  const results = await Promise.all(
    [1, 2].map(() =>
      B()
        .post(b + "/1/record-payment")
        .send({ amount: 431 }),
    ),
  );
  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  expect((await B().get(b + "/1")).body.data).toMatchObject({
    business: "One",
    payments: [{ amount: 431 }],
  });
});
test("local configuration accepts loopback and rejects credentials", async () => {
  const { httpOrigin } = await import("../shared/http.js");
  for (const v of ["http://127.0.0.1:4001", "http://localhost:5173"])
    expect(httpOrigin.parse(v)).toBe(v);
  for (const v of ["ftp://example.com", "http://user@localhost", "invalid"])
    expect(httpOrigin.safeParse(v).success).toBe(false);
});
