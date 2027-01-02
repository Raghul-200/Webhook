import { port, origin } from "../../../shared/http.js";
import { z } from "zod";
import { existsSync } from "node:fs";
if (existsSync("services/invoice/.env"))
  process.loadEnvFile("services/invoice/.env");
export const env = z
  .object({
    INVOICE_PORT: port.default(4002),
    INVOICE_DB: z.string().min(1).default("invoices.db"),
    ORIGIN: origin,
  })
  .parse(process.env);
