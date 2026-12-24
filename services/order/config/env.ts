import { port, origin } from "../../../shared/http.js";
import { z } from "zod";
import { existsSync } from "node:fs";
if (existsSync("services/order/.env"))
  process.loadEnvFile("services/order/.env");
export const env = z
  .object({
    ORDER_PORT: port.default(4001),
    ORDER_DB: z.string().min(1).default("orders.db"),
    ORIGIN: origin,
  })
  .parse(process.env);
