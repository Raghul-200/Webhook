import { invoices } from "./app.js";
import { env } from "./config/env.js";
import { start } from "../../shared/http.js";
const { app, db } = invoices(
  env.INVOICE_DB,
  env.ORIGIN,
  env.ORDER_URL,
  env.TIMEOUT_MS,
);
start(app, db, env.INVOICE_PORT);
