import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import * as auth from "../controllers/auth.controller.js";

const router = Router();
const limit = rateLimit({
  windowMs: 900000,
  limit: 20,
  message: { error: "Too many attempts. Try again in 15 minutes." },
});
router.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (req.method === "POST" && !req.is("application/json"))
    return res.status(415).json({ error: "JSON required." });
  next();
});
router.post("/login", limit, auth.login);
router.post("/register", limit, auth.register);
router.get("/me", auth.me);
router.post("/logout", auth.logout);
export default router;
