import { bridge, engineCall, disconnect } from "./bridge.js";
import { createHash, randomBytes } from "node:crypto";
import * as projects from "../repositories/project.repository.js";
import { ApiError } from "../utils/ApiError.js";
import { projectInput, projectPatch } from "../validators/project.validator.js";
import { checkDomain, verificationUrl } from "./domainVerification.js";
import { z } from "zod";

const skipped = {
  dnsStatus: "not_required",
  checkedAt: null,
  verificationError: null,
} as const;
function verification(domain: string | null) {
  return domain
    ? { verificationUrl: verificationUrl(domain) }
    : { ...skipped, verificationUrl: null };
}
function validated(body: unknown) {
  const result = projectInput.safeParse(body);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new ApiError(
      400,
      issue.code === "custom"
        ? issue.message
        : "Enter an organization name, a domain and 1 to 10 valid endpoints.",
    );
  }
  return result.data;
}

export async function create(ownerId: string, body: unknown) {
  const input = validated(body);
  const secretKey = "whsec_" + randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(secretKey).digest("hex");
  const id = await projects.create(ownerId, input, hash);
  return {
    id,
    ...input,
    secretKey,
    checkedAt: null,
    verificationError: null,
    ...verification(input.domain),
  };
}

export async function list(ownerId: string) {
  return (await projects.list(ownerId)).map((project) => ({
    ...project,
    ...verification(project.domain),
  }));
}

function projectId(value: unknown) {
  const result = z.uuid().safeParse(value);
  if (!result.success) throw new ApiError(404, "Project not found.");
  return result.data;
}

export async function update(ownerId: string, value: unknown, body: unknown) {
  const id = projectId(value);
  const patch = projectPatch.safeParse(body);
  if (!patch.success) throw new ApiError(400, "Enter valid project settings.");
  const saved = await projects.edit(
    ownerId,
    id,
    (current) => validated({ ...current, ...patch.data }),
    async (current, input) => {
      if (current.engine_id !== (await bridge()).installation)
        throw new ApiError(
          409,
          "This project belongs to another HookBridge installation. Use its PostgreSQL database.",
        );
      await engineCall(async () =>
        (await bridge()).manage(
          {
            id,
            owner: ownerId,
            endpoints: input.endpoints,
            version: current.version + 1,
          },
          { action: "reconfigure", previous: current.endpoints },
        ),
      );
    },
  );
  if (!saved) throw new ApiError(404, "Project not found.");
  return { ...saved, ...verification(saved.domain) };
}

export async function verify(ownerId: string, value: unknown) {
  const id = projectId(value);
  const target = await projects.verificationTarget(ownerId, id);
  if (!target) throw new ApiError(404, "Project not found.");
  if (!target.domain) return skipped;
  const error = await checkDomain(target.domain, id, target.secret_hash);
  const result = await projects.saveCheck(
    ownerId,
    id,
    target.started,
    target.version,
    error,
  );
  if (!result) {
    const latest = await projects.verificationTarget(ownerId, id);
    if (!latest) throw new ApiError(404, "Project not found.");
    if (!latest.domain) return skipped;
    throw new ApiError(409, "Project changed. Refresh and try again.");
  }
  return result;
}

export async function remove(ownerId: string, value: unknown) {
  const id = projectId(value);
  const installation = await disconnect(ownerId, id);
  if (!(await projects.remove(ownerId, id, installation)))
    throw new ApiError(409, "Project changed. Refresh and try again.");
}
