import { Router, type Request, type CookieOptions } from "express";
import { rateLimit } from "express-rate-limit";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { env } from "../config/env.js";
import { ApiError } from "../utils/ApiError.js";

export const operator = Router();
const name = "webhook_operator";
const lifetime = 8 * 60 * 60 * 1000;
const cookie: CookieOptions = {
  httpOnly: true,
  secure: env.NODE_ENV === "production",
  sameSite: "strict",
  path: "/webhook/admin",
};
// Separate opaque sessions cannot be exchanged for developer JWTs.
const sessions = new Map<string, number>();
const digest = (s: string) => createHash("sha256").update(s).digest();
const token = (req: Request) =>
  req.headers.cookie?.match(
    /(?:^|;\s*)webhook_operator=([a-f0-9]{64})(?:;|$)/,
  )?.[1] ?? "";
export function isOperator(req: Request) {
  return (sessions.get(token(req)) ?? 0) > Date.now();
}
const login = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password: z.string().min(1).max(128),
});
operator.post(
  "/login",
  rateLimit({
    windowMs: 900000,
    limit: 10,
    skipSuccessfulRequests: true,
    message: { error: "Too many attempts. Try again in 15 minutes." },
  }),
  (req, res) => {
    const email = env.ADMIN_EMAIL?.trim().toLowerCase(),
      password = env.ADMIN_PASSWORD;
    if (
      !email ||
      !z.email().safeParse(email).success ||
      !password?.trim() ||
      password.length < 12 ||
      password.length > 128
    )
      throw new ApiError(
        503,
        "Operator sign-in is disabled. Check ADMIN_EMAIL and ADMIN_PASSWORD in the backend configuration.",
      );
    const body = login.safeParse(req.body);
    if (
      !body.success ||
      !timingSafeEqual(digest(body.data.password), digest(password)) ||
      body.data.email !== email
    )
      throw new ApiError(401, "Incorrect email or password.");
    const id = randomBytes(32).toString("hex");
    sessions.delete(token(req));
    for (const [key, expires] of sessions)
      if (expires <= Date.now()) sessions.delete(key);
    if (sessions.size >= 100) sessions.delete(sessions.keys().next().value!);
    sessions.set(id, Date.now() + lifetime);
    res.cookie(name, id, { ...cookie, maxAge: lifetime }).json({ admin: true });
  },
);
operator.get("/session", (req, res) => res.json({ admin: isOperator(req) }));
operator.post("/logout", (req, res) => {
  sessions.delete(token(req));
  res.clearCookie(name, cookie).sendStatus(204);
});
