import { Router } from "express";
import { authRoutes } from "./auth.routes.js";
import { webhook } from "../config/env.js";
import { requestContext } from "../middleware/requestContext.js";

const routes = Router();
routes.use(["/api/v1/auth", "/api/auth"], requestContext, authRoutes());
routes.use(
  requestContext,
  authRoutes({
    login: webhook.login.pathname,
    register: webhook.register.pathname,
    home: webhook.home.pathname,
    logout: "/webhook/logout",
  }),
);
export default routes;
