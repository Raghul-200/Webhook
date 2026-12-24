import express from "express";
import helmet from "helmet";
import routes from "./routes/index.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { notFound } from "./middleware/notFound.js";
import { env } from "./config/env.js";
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
app.use(["/api/v1", "/api"], express.json({ limit: "8kb" }), routes);
if (env.NODE_ENV === "production") {
  app.use(express.static("../frontend/dist"));
  app.get(["/login", "/register", "/account"], (_, res) =>
    res.sendFile("index.html", { root: "../frontend/dist" }),
  );
}
app.use(notFound, errorHandler);
