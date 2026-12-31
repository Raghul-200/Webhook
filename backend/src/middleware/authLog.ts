import type { RequestHandler } from "express";

export function authLog(action: "register" | "login"): RequestHandler {
  return (_req, res, next) => {
    res.on("finish", () => {
      const outcome = res.statusCode < 300 ? "succeeded" : "failed";
      const account = res.locals.userId ? ` user_id=${res.locals.userId}` : "";
      console.info(
        `${new Date().toISOString()} [auth] ${action} ${outcome} HTTP ${res.statusCode}${account}`,
      );
    });
    next();
  };
}
