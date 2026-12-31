import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { ApiError } from "../utils/ApiError.js";
import * as users from "../repositories/user.repository.js";
import { credentials, registration } from "../validators/user.validator.js";
import type { SessionUser, Claims } from "../types/user.types.js";

export const sessionSeconds = 7 * 24 * 60 * 60;

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password,
      salt,
      64,
      { N: 32768, r: 8, p: 3, maxmem: 67108864 },
      (err, key) => (err ? reject(err) : resolve(key)),
    ),
  );
}
function signIn({ id, name, email, session_version: v }: SessionUser) {
  const token = jwt.sign({ v }, env.JWT_SECRET, {
    subject: id,
    expiresIn: sessionSeconds,
    algorithm: "HS256",
  });
  return { token, userId: id, user: { name, email } };
}
export async function register(body: unknown) {
  const result = registration.safeParse(body);
  if (!result.success)
    throw new ApiError(400, "Check your name, email and password length.");
  const { name, email, password } = result.data;
  const salt = randomBytes(16).toString("hex");
  const hash = await derive(password, salt);
  const user = await users.create(
    name,
    email,
    salt + "." + hash.toString("hex"),
  );
  if (!user)
    throw new ApiError(
      409,
      "This email is already registered. Please sign in.",
    );
  return signIn(user);
}

export async function login(body: unknown) {
  const result = credentials.safeParse(body);
  if (!result.success)
    throw new ApiError(400, "Enter a valid email and password.");
  const { email, password } = result.data;
  const user = await users.byEmail(email);
  const [salt, hash] = user?.password_hash.split(".") ?? ["missing", ""];
  const candidate = await derive(password, salt);
  if (!user || !timingSafeEqual(candidate, Buffer.from(hash, "hex")))
    throw new ApiError(401, "Incorrect email or password.");
  const updated = await users.recordLogin(user.id, user.session_version);
  if (!updated)
    throw new ApiError(401, "Session changed. Please sign in again.");
  return signIn(updated);
}

export function verify(token?: string): Claims | null {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, env.JWT_SECRET, {
      algorithms: ["HS256"],
    });
    if (
      typeof payload === "object" &&
      payload.sub &&
      typeof payload.v === "number"
    )
      return { sub: payload.sub, v: payload.v };
  } catch {
    return null;
  }
  return null;
}
export async function me(claims: Claims | null) {
  const user = claims && (await users.current(claims));
  if (!user) throw new ApiError(401, "Please sign in.");
  return user;
}
export async function logout(claims: Claims | null) {
  if (claims) await users.revoke(claims);
}
