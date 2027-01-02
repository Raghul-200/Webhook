import { bridge } from "./services/bridge.js";
import express from "express";
import helmet from "helmet";
import routes from "./routes/index.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { notFound } from "./middleware/notFound.js";
import { env, webhook } from "./config/env.js";
export const app = express();
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        "upgrade-insecure-requests": env.NODE_ENV === "production" ? [] : null,
      },
    },
  }),
);
// Keep the complete SDK path and its own raw request limits. No session fallback.
app.use(async (req, res, next) => {
  if (req.path === "/v1" || req.path.startsWith("/v1/"))
    return (await bridge()).api(req, res, next);
  next();
});
if (env.NODE_ENV === "production") {
  app.use(express.static("../frontend/dist"));
  app.get(
    [
      webhook.login.pathname,
      webhook.register.pathname,
      webhook.home.pathname,
      "/login",
      "/register",
      "/account",
      "/admin/login",
      "/admin/home",
    ],
    (req, res, next) => {
      res.vary("Accept");
      if (!req.get("accept")?.includes("text/html")) return next();
      res.sendFile("index.html", { root: "../frontend/dist" });
    },
  );
}
app.use("/webhook/projects", express.json({ limit: "64kb" }));
app.use(express.json({ limit: "8kb" }), routes);
app.use(notFound, errorHandler);
