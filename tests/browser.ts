import { chromium } from "playwright";
import { orders } from "../services/order/app.js";
import { invoices } from "../services/invoice/app.js";
import express from "express";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import assert from "node:assert/strict";
import { resolve } from "node:path";
const order = orders(":memory:", "http://localhost");
const server = order.app.listen(0, "127.0.0.1");
await once(server, "listening");
const bill = invoices(
  ":memory:",
  "http://localhost",
  "http://127.0.0.1:" + (server.address() as AddressInfo).port,
  3000,
);
const app = express();
for (const [path, target] of [
  ["order", order.app],
  ["invoice", bill.app],
] as const)
  app.use("/" + path + "-api", (req, res, next) => {
    req.url = "/api/v1" + req.url;
    target(req, res, next);
  });
app.use(express.static("frontend/dist"));
app.get("/{*rest}", (_, res) =>
  res.sendFile(resolve("frontend/dist/index.html")),
);
const web = app.listen(0, "127.0.0.1");
await once(web, "listening");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
const page = await browser.newPage();
page.setDefaultTimeout(5000);
const click = (name: string) =>
  page.getByRole("button", { name, exact: true }).last().click();
const link = (name: string) =>
  page.getByRole("link", { name, exact: true }).first().click();
const fill = (name: string, s: string) =>
  page.getByLabel(name, { exact: true }).last().fill(s);
const step = async (name: string) => {
  await click(name);
  await page
    .getByRole("dialog")
    .getByRole("button", { name, exact: true })
    .click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
};
try {
  await page.goto("http://127.0.0.1:" + (web.address() as AddressInfo).port);
  await link("Customers");
  await link("New customer");
  await fill("Name", "Jamie Stone");
  await fill("Email", "jamie@example.com");
  await fill("Phone", "1234567890");
  await fill("Billing address", "West Road");
  await click("Save customer");
  await link("New order");
  await fill("Item name", "Chair");
  await fill("Unit price", "12.99");
  await fill("Tax %", "10");
  await click("Add item");
  await fill("Item name", "Table");
  await fill("Unit price", "100");
  await click("Save as draft");
  await step("Confirm order");
  await step("Start processing");
  await step("Complete order");
  await link("Generate invoice");
  await page.locator('select option[value="1"]').waitFor({ state: "attached" });
  await click("Generate invoice");
  await step("Issue invoice");
  const download = page.waitForEvent("download");
  await link("Download PDF");
  assert.equal(await (await download).failure(), null);
  await step("Record payment");
  await page.getByText("Paid", { exact: true }).waitFor();
  assert.equal(bill.db.one("SELECT amount FROM payments").amount, 11429);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= 390),
  );
  console.log("Browser workflow passed");
} catch (e) {
  console.log(await page.locator("body").innerText());
  throw e;
} finally {
  await browser.close();
  web.close();
  server.close();
  order.db.db.close();
  bill.db.db.close();
}
