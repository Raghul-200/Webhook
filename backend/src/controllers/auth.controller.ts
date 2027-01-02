import type { RequestHandler, CookieOptions } from "express";
import * as auth from "../services/auth.service.js";
import { env } from "../config/env.js";
const cookie: CookieOptions = {
  httpOnly: true,
  sameSite: "strict",
  secure: env.NODE_ENV === "production",
  path: "/",
};
function authenticate(action: "login" | "register"): RequestHandler {
  return async (req, res) => {
    const { token, user, userId } = await auth[action](req.body);
    res.locals.userId = userId;
    res
      .status(action === "register" ? 201 : 200)
      .cookie("relay", token, { ...cookie, maxAge: auth.sessionSeconds * 1000 })
      .json(user);
  };
}
export const register = authenticate("register");
export const login = authenticate("login");
export const me: RequestHandler = async (_, res) => {
  const user = await auth.me(res.locals.claims);
  res.json(
    env.ADMIN_USER_IDS.includes(user.id) ? { ...user, admin: true } : user,
  );
};
export const logout: RequestHandler = async (_, res) => {
  await auth.logout(res.locals.claims);
  res.clearCookie("relay", cookie).sendStatus(204);
};
