import { port, origin, httpOrigin } from "../../../shared/http.js";
import { z } from "zod";
import { existsSync } from "node:fs";
if (existsSync("services/invoice/.env"))
  process.loadEnvFile("services/invoice/.env");
export const env = z
  .object({
    INVOICE_PORT: port.default(4002),
    INVOICE_DB: z.string().min(1).default("invoices.db"),
    ORIGIN: origin,
    ORDER_URL: httpOrigin.default("http://127.0.0.1:4001"),
    TIMEOUT_MS: z.coerce.number().int().positive().max(60000).default(5000),
  })
  .parse(process.env);
