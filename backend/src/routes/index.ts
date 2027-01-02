import { messagingRoutes } from "./messaging.js";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { authRoutes } from "./auth.routes.js";
import { webhook } from "../config/env.js";
import { requestContext } from "../middleware/requestContext.js";
import {
  createProject,
  listProjects,
  verifyProject,
  deleteProject,
  updateProject,
} from "../controllers/project.controller.js";

const routes = Router();
routes.use(requestContext, (req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (
    (req.method === "POST" || req.method === "PATCH") &&
    !req.is("application/json")
  )
    return res.status(415).json({ error: "JSON required." });
  next();
});
routes.use(messagingRoutes);
routes.route("/webhook/projects").get(listProjects).post(createProject);
routes.post(
  "/webhook/projects/:id/verify",
  rateLimit({
    windowMs: 60_000,
    limit: 12,
    message: {
      error: "Too many verification requests. Try again in a minute.",
    },
  }),
  verifyProject,
);
routes.patch("/webhook/projects/:id", updateProject);
routes.delete("/webhook/projects/:id", deleteProject);
routes.use(["/api/v1/auth", "/api/auth"], authRoutes());
routes.use(
  authRoutes({
    login: webhook.login.pathname,
    register: webhook.register.pathname,
    home: webhook.home.pathname,
    logout: "/webhook/logout",
  }),
);
export default routes;
