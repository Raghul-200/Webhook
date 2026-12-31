import { createHash, randomBytes } from "node:crypto";
import * as projects from "../repositories/project.repository.js";
import { ApiError } from "../utils/ApiError.js";
import { projectInput } from "../validators/project.validator.js";
import { checkDomain, verificationUrl } from "./domainVerification.js";
import { z } from "zod";

export async function create(ownerId: string, body: unknown) {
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
  const secretKey = "whsec_" + randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(secretKey).digest("hex");
  const id = await projects.create(ownerId, result.data, hash);
  return {
    id,
    ...result.data,
    secretKey,
    verificationUrl: verificationUrl(result.data.domain),
    checkedAt: null,
    verificationError: null,
  };
}

export async function list(ownerId: string) {
  return (await projects.list(ownerId)).map((project) => ({
    ...project,
    verificationUrl: verificationUrl(project.domain),
  }));
}

function projectId(value: unknown) {
  const result = z.uuid().safeParse(value);
  if (!result.success) throw new ApiError(404, "Project not found.");
  return result.data;
}

export async function verify(ownerId: string, value: unknown) {
  const id = projectId(value);
  const target = await projects.verificationTarget(ownerId, id);
  if (!target) throw new ApiError(404, "Project not found.");
  const error = await checkDomain(target.domain, id, target.secret_hash);
  const result = await projects.saveCheck(ownerId, id, target.started, error);
  if (!result) throw new ApiError(404, "Project not found.");
  return result;
}

export async function remove(ownerId: string, value: unknown) {
  if (!(await projects.remove(ownerId, projectId(value))))
    throw new ApiError(404, "Project not found.");
}
