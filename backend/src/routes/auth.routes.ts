import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import * as auth from "../controllers/auth.controller.js";
import { authLog } from "../middleware/authLog.js";

const limit = rateLimit({
  windowMs: 900000,
  limit: 20,
  message: { error: "Too many attempts. Try again in 15 minutes." },
});
export function authRoutes(
  paths = {
    login: "/login",
    register: "/register",
    home: "/me",
    logout: "/logout",
  },
) {
  const router = Router();
  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (req.method === "POST" && !req.is("application/json"))
      return res.status(415).json({ error: "JSON required." });
    next();
  });
  router.post(paths.login, authLog("login"), limit, auth.login);
  router.post(paths.register, authLog("register"), limit, auth.register);
  router.get(paths.home, auth.me);
  router.post(paths.logout, auth.logout);
  return router;
}
