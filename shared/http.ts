import express, {
  type ErrorRequestHandler,
  type Express,
  type Response,
} from "express";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { Fault } from "./model.js";
import type { Store } from "./db.js";
export const port = z.coerce.number().int().positive().max(65535);
export const httpOrigin = z
  .url({ protocol: /^https?$/ })
  .refine(
    (v) => URL.canParse(v) && new URL(v).origin === v,
    "Use an HTTP origin without a trailing slash",
  );
export const origin = httpOrigin.default("http://localhost:5173");
export const key = z.coerce.number().int().positive().safe();
export const send = (r: Response, data: unknown, status = 200) =>
  r.status(status).json({ data });
export function api(
  db: Store,
  allowed: string,
  mount?: (app: Express) => void,
) {
  const app = express();
  app.use(
    helmet(),
    cors({ origin: allowed }),
    (q, r, next) => {
      if (
        q.headers["sec-fetch-site"] === "cross-site" &&
        q.headers.origin !== allowed
      ) {
        r.status(403).json({ error: "Cross-site request rejected" });
        return;
      }
      next();
    },
    (req, res, next) => {
      res.on("finish", () => {
        if (process.env.NODE_ENV !== "test")
          console.log(
            JSON.stringify({
              at: new Date(),
              method: req.method,
              route: req.route?.path,
              status: res.statusCode,
            }),
          );
      });
      next();
    },
    rateLimit({
      windowMs: 60000,
      limit: 600,
      message: { error: "Too many requests" },
    }),
  );
  mount?.(app);
  app.use(express.json({ limit: "256kb" }));
  app.get("/health", (_, r) => {
    db.one("SELECT count(*) FROM sqlite_master");
    send(r, { ok: true });
  });
  return app;
}
export function finish(app: Express) {
  app.use((_, r) => r.status(404).json({ error: "Unknown endpoint" }));
  const handler: ErrorRequestHandler = (e, _, r, next) => {
    if (r.headersSent) return next(e);
    const fault =
      e instanceof Fault
        ? e
        : e instanceof z.ZodError
          ? new Fault(
              400,
              e.issues
                .map((i) => i.path.join(".") + " " + i.message)
                .join(", "),
            )
          : e.status === 413
            ? new Fault(413, "Payload too large")
            : e.status === 400
              ? new Fault(400, "Invalid JSON")
              : e.errcode === 2067
                ? new Fault(409, "Record already exists")
                : e.code === "ERR_SQLITE_ERROR"
                  ? new Fault(503, "Storage unavailable, try again")
                  : new Fault(500, "Request failed");
    r.status(fault.status).json({ error: fault.message });
  };
  app.use(handler);
  return app;
}
export async function start(
  app: Express,
  db: Store,
  port: number,
  hooks?: import("./bridge.js").Events,
  host = "127.0.0.1",
) {
  if (process.argv.includes("--migrate")) return db.db.close();
  if (process.argv.includes("--recover")) {
    try {
      if (!hooks) throw Error("Enable HookBridge before recovery");
      const id = Number(process.argv[process.argv.indexOf("--recover") + 1]);
      if (!Number.isSafeInteger(id) || id <= 0)
        throw Error("Provide a publication row ID");
      await hooks.recover(id);
    } finally {
      db.db.close();
    }
    return;
  }
  void hooks?.flush();
  const server = app.listen(port, host, () =>
    console.log(JSON.stringify({ host, port, ready: true })),
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () =>
      server.close(async () => {
        await hooks?.flush();
        db.db.close();
      }),
    );
}
