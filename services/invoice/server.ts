import { invoices } from "./app.js";
import { env } from "./config/env.js";
import { start } from "../../shared/http.js";
const { app, db, hooks } = invoices(env.INVOICE_DB, env.ORIGIN);
start(app, db, env.INVOICE_PORT, hooks, "0.0.0.0");
