import { createBridge, Problem } from "../../engine/src/dashboard.js";
import { ApiError } from "../utils/ApiError.js";
import { db } from "../config/database.js";
import { z } from "zod";

let instance: ReturnType<typeof createBridge> | undefined;
export async function bridge() {
  return await (instance ??= createBridge());
}
export async function closeBridge() {
  await (await instance)?.close();
  instance = undefined;
}

export const replayFields = {
  deliveryId: z.uuid(),
  reason: z.string().trim().min(1).max(1024),
  key: z.uuid(),
};
const serviceId = z.string().regex(/^service-(?:[1-9]|10)$/);
const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("connect") }),
  z.strictObject({
    action: z.enum(["issue", "stage", "verify", "requestApproval"]),
    serviceId,
  }),
  z.strictObject({ action: z.literal("revoke"), serviceId, keyId: z.uuid() }),
  z.strictObject({
    action: z.literal("subscribe"),
    serviceId,
    producerServiceId: serviceId,
    name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/),
    schema: z.record(z.string(), z.unknown()).optional(),
  }),
  z.strictObject({
    action: z.literal("unsubscribe"),
    subscriptionId: z.uuid(),
  }),
  z.strictObject({ action: z.literal("replay"), ...replayFields }),
]);

export async function engineCall<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof Problem)
      throw new ApiError(err.status, err.error.message);
    throw err;
  }
}

type ProjectRow = {
  id: string;
  owner: string;
  endpoints: string[];
  engine_id: string | null;
  version: number;
  verified: boolean;
};
async function project(owner: string, value: unknown, connect = false) {
  if (!z.uuid().safeParse(value).success)
    throw new ApiError(404, "Project not found.");
  const { rows } = await db.query<ProjectRow>(
    `SELECT id,owner_id AS owner,engine_id,target_version AS version,(domain IS NULL OR (checked_at IS NOT NULL AND verification_error IS NULL)) AS verified,
      ARRAY(SELECT url FROM relay_endpoints WHERE project_id=p.id ORDER BY position) AS endpoints
     FROM relay_projects p WHERE id=$1 AND owner_id=$2`,
    [value, owner],
  );
  const row = rows[0];
  if (!row) throw new ApiError(404, "Project not found.");
  let engine: Awaited<ReturnType<typeof bridge>> | undefined;
  if (row.engine_id) {
    engine = await bridge();
    if (row.engine_id !== engine.installation)
      throw new ApiError(
        409,
        "This project belongs to another HookBridge installation. Use its PostgreSQL database.",
      );
  }
  if (connect && !row.engine_id && row.verified) {
    engine = await bridge();
    // Bind first. Lost responses can repeat connect, and deletion can fence a pending connect.
    const result = await db.query(
      `UPDATE relay_projects SET engine_id=$3 WHERE id=$1 AND owner_id=$2
      AND (domain IS NULL OR (checked_at IS NOT NULL AND verification_error IS NULL)) AND (engine_id IS NULL OR engine_id=$3) AND target_version=$4`,
      [value, owner, engine.installation, row.version],
    );
    if (!result.rowCount)
      throw new ApiError(409, "Project changed. Refresh and try again.");
    row.engine_id = engine.installation;
  }
  return row;
}

export async function messaging(owner: string, value: unknown, body?: unknown) {
  const parsed = body === undefined ? null : command.safeParse(body);
  if (parsed && !parsed.success)
    throw new ApiError(
      400,
      "Invalid messaging request. Check the service, event and required fields.",
    );
  const cmd = parsed?.data ?? { action: "status" };
  const row = await project(owner, value, cmd.action === "connect");
  if (
    !row.verified &&
    !["status", "revoke", "unsubscribe"].includes(cmd.action)
  )
    throw new ApiError(409, "Verify the project domain first.");
  if (!row.engine_id) {
    if (cmd.action === "status") return { connected: false };
    throw new ApiError(409, "Connect the project first.");
  }
  try {
    return { connected: true, ...(await (await bridge()).manage(row, cmd)) };
  } catch (err) {
    if (
      err instanceof Problem &&
      err.error.code === "NOT_CONNECTED" &&
      cmd.action === "status"
    )
      return { connected: false };
    if (err instanceof Problem)
      throw new ApiError(err.status, err.error.message);
    throw err;
  }
}

export async function disconnect(owner: string, id: string) {
  const row = await project(owner, id);
  if (row.engine_id)
    await engineCall(async () => (await bridge()).manage(row, { action: "retire" }));
  return row.engine_id;
}
