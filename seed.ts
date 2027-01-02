import { orders } from "./services/order/app.js";
import { invoices } from "./services/invoice/app.js";
import { calculate } from "./shared/model.js";
import { existsSync } from "node:fs";
for (const k of ["order", "invoice"])
  if (existsSync("services/" + k + "/.env"))
    process.loadEnvFile("services/" + k + "/.env");
const { db: o } = orders(
  process.env.ORDER_DB || "orders.db",
  "http://localhost:5173",
  { HOOKBRIDGE_ENABLED: "false" },
);
const { db: b } = invoices(
  process.env.INVOICE_DB || "invoices.db",
  "http://localhost:5173",
  { HOOKBRIDGE_ENABLED: "false" },
);
if (
  o.all("SELECT id FROM customers LIMIT 1").length ||
  b.all("SELECT id FROM invoices LIMIT 1").length
)
  throw Error("Seed requires empty databases");
const names = [
  "Olivia Bennett",
  "Daniel Foster",
  "Sofia Garcia",
  "James Wilson",
  "Ava Robinson",
  "Henry Chen",
  "Amelia Taylor",
  "Leo Martin",
  "Isabella Reed",
  "Noah Brooks",
  "Mia Campbell",
  "Lucas Anderson",
];
const items = [
  "Oak desk",
  "Task chair",
  "Table lamp",
  "Modular shelf",
  "Monitor stand",
  "Side table",
  "Linen cushion",
  "Writing desk",
];
const business = "Evergreen Studio";
const stamp = (days: number) =>
  new Date(Date.now() - days * 86400000).toISOString();
b.run("UPDATE settings SET business=?", business);
const clients = names.map((name, i) => {
  const c = {
    name,
    email: name.split(" ")[0].toLowerCase() + "@example.com",
    phone: "+1 202 555 01" + String(i).padStart(2, "0"),
    address: 100 + i + " Maple Street, Portland, OR 97205",
  };
  return {
    ...c,
    customerId: o.insert("customers", {
      ...c,
      createdAt: stamp(90),
      updatedAt: stamp(90),
    }),
  };
});
for (let i = 95; i >= 0; i--) {
  const { customerId, ...contact } = clients[i % 12],
    createdAt = stamp(i * 0.31),
    updatedAt = createdAt;
  const status = [
    "CONFIRMED",
    "COMPLETED",
    "PROCESSING",
    "DRAFT",
    "CANCELLED",
    "COMPLETED",
    "COMPLETED",
    "PROCESSING",
    "CONFIRMED",
    "COMPLETED",
    "COMPLETED",
    "COMPLETED",
    "DRAFT",
    "COMPLETED",
    "COMPLETED",
    "COMPLETED",
  ][i % 16];
  const { items: lines, ...sums } = calculate(
    [0, 1].map((j) => ({
      name: items[(i + j) % 8],
      description: "",
      quantity: 1 + ((i + j) % 3),
      unitPrice: 100 * (42 + ((i * 67 + j * 23) % 320)),
      discount: 0,
      taxRate: 750,
    })),
  );
  const common = { ...sums, currency: "USD", notes: "", createdAt, updatedAt };
  const orderId = o.insert("orders", { ...common, customerId, status });
  o.lines("order", orderId, lines);
  const steps = ["DRAFT", "CONFIRMED", "PROCESSING", "COMPLETED"];
  const flow =
    status === "CANCELLED"
      ? ["DRAFT", status]
      : steps.slice(0, steps.indexOf(status) + 1);
  flow.forEach((s, j) =>
    o.insert("order_history", {
      orderId,
      previous: flow[j - 1] || null,
      status: s,
      description:
        [
          "Order created",
          "Order confirmed",
          "Processing started",
          "Order completed",
        ][steps.indexOf(s)] || "Order cancelled",
      createdAt,
    }),
  );
  if (status === "COMPLETED" && i > 2) {
    const paid = i % 3 !== 0,
      invoiceId = b.insert("invoices", {
        ...common,
        ...contact,
        orderId,
        orderNumber: o.one("SELECT number FROM orders WHERE id=?", orderId)
          .number,
        business,
        issueDate: createdAt.slice(0, 10),
        dueDate: stamp(i * 0.31 - 14).slice(0, 10),
        status: paid ? "PAID" : "ISSUED",
      });
    b.lines("invoice", invoiceId, lines);
    if (paid)
      b.insert("payments", { invoiceId, amount: sums.total, createdAt });
    const flow = paid ? ["DRAFT", "ISSUED", "PAID"] : ["DRAFT", "ISSUED"];
    flow.forEach((status, j) =>
      b.insert("invoice_history", {
        invoiceId,
        previous: flow[j - 1] || null,
        status,
        description: [
          "Invoice generated",
          "Invoice issued",
          "Payment recorded",
        ][j],
        createdAt,
      }),
    );
  }
}
o.db.close();
b.db.close();
