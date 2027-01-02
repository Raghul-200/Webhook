import { operator, isOperator } from "./operator.js";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { db } from "../config/database.js";
import { env } from "../config/env.js";
import { me } from "../services/auth.service.js";
import {
  bridge,
  engineCall,
  messaging,
  replayFields,
} from "../services/bridge.js";
import { ApiError } from "../utils/ApiError.js";

export const messagingRoutes = Router();
const path = "/webhook/projects/:id/messaging";
const limit = rateLimit({
  windowMs: 60000,
  limit: 60,
  message: { error: "Too many actions. Try again shortly." },
});
messagingRoutes.get(path, async (req, res) => {
  const user = await me(res.locals.claims);
  res.json(await messaging(user.id, req.params.id));
});
messagingRoutes.post(path, limit, async (req, res) => {
  const user = await me(res.locals.claims);
  res.json(await messaging(user.id, req.params.id, req.body ?? null));
});

messagingRoutes.use("/webhook/admin", operator);
messagingRoutes.use("/webhook/admin", async (req, res, next) => {
  if (isOperator(req)) {
    res.locals.admin = "env_operator";
    return next();
  }
  const user = await me(res.locals.claims);
  if (!env.ADMIN_USER_IDS.includes(user.id))
    throw new ApiError(403, "Administrator access required.");
  res.locals.admin = user.id;
  next();
});
messagingRoutes.get("/webhook/admin", async (_req, res) => {
  const overview = await (await bridge()).overview();
  const ids = [...new Set(overview.approvals.map((a) => a.project.slice(4)))];
  const projects = ids.length
    ? (
        await db.query(
          `SELECT p.id,p.owner_id,p.organization_name,u.email FROM relay_projects p
      JOIN relay_users u ON u.id=p.owner_id WHERE p.id=ANY($1::uuid[])`,
          [ids],
        )
      ).rows
    : [];
  const meta = new Map(projects.map((p) => ["web_" + p.id, p]));
  const approvals = overview.approvals.map(({ owner, url, ...item }) => {
    const p = meta.get(item.project);
    const target = new URL(url);
    return {
      ...item,
      url: target.origin + target.pathname + (target.search ? "?…" : ""),
      developer: p?.owner_id === owner ? p.email : owner,
      organization: p?.organization_name ?? item.project,
    };
  });
  res.json({ ...overview, approvals });
});
messagingRoutes.post("/webhook/admin/approvals", limit, async (req, res) => {
  const parsed = z
    .strictObject({
      requestId: z.uuid(),
      action: z.enum(["approve", "reject", "revoke"]),
    })
    .safeParse(req.body);
  if (!parsed.success)
    throw new ApiError(400, "Choose a request and decision.");
  res.json(await engineCall(async () => (await bridge()).decide(res.locals.admin, parsed.data)));
});
messagingRoutes.post("/webhook/admin/replay", limit, async (req, res) => {
  const result = z
    .strictObject({
      ...replayFields,
      project: z.string().regex(/^[A-Za-z0-9_-]+$/),
    })
    .safeParse(req.body);
  if (!result.success)
    throw new ApiError(
      400,
      "A project, delivery, reason and retry key are required.",
    );
  res
    .status(202)
    .json(await engineCall(async () => (await bridge()).retry(res.locals.admin, result.data)));
});
