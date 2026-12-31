import { config } from "dotenv";
import { z } from "zod";
config({ quiet: true });
export const env = z
  .object({
    DATABASE_URL: z.string().url(),
    JWT_SECRET: z.string().min(32),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    WEBHOOK_LOGIN_URL: z.url().optional(),
    WEBHOOK_REGISTER_URL: z.url().optional(),
    WEBHOOK_HOME_URL: z.url().optional(),
    LOCAL_VERIFICATION_PORT: z.coerce
      .number()
      .int()
      .min(1)
      .max(65535)
      .default(4000),
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .default("development"),
  })
  .parse(process.env);

const base = "http://localhost:" + env.PORT + "/webhook/";
export const webhook = {
  login: new URL(env.WEBHOOK_LOGIN_URL ?? "login", base),
  register: new URL(env.WEBHOOK_REGISTER_URL ?? "register", base),
  home: new URL(env.WEBHOOK_HOME_URL ?? "home", base),
};
