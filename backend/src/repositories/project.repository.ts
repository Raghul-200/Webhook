import { db } from "../config/database.js";
import type { ProjectInput } from "../validators/project.validator.js";

export async function create(
  ownerId: string,
  input: ProjectInput,
  secretHash: string,
) {
  // One statement keeps the project and its ordered endpoints atomic.
  const result = await db.query<{ id: string }>(
    `WITH project AS (
       INSERT INTO relay_projects (owner_id, organization_name, domain, secret_hash)
       VALUES ($1, $2, $3, $4) RETURNING id
     )
     INSERT INTO relay_endpoints (project_id, position, url)
     SELECT project.id, endpoint.position, endpoint.url
     FROM project CROSS JOIN unnest($5::text[]) WITH ORDINALITY AS endpoint(url, position)
     RETURNING project_id AS id`,
    [
      ownerId,
      input.organizationName,
      input.domain,
      secretHash,
      input.endpoints,
    ],
  );
  return result.rows[0].id;
}

export interface Check {
  checkedAt: Date | null;
  verificationError: string | null;
}

export async function list(ownerId: string) {
  const result = await db.query<ProjectInput & { id: string } & Check>(
    `SELECT p.id, p.organization_name AS "organizationName", p.domain,
            p.checked_at AS "checkedAt", p.verification_error AS "verificationError",
            array_agg(e.url ORDER BY e.position) AS endpoints
     FROM relay_projects p JOIN relay_endpoints e ON e.project_id = p.id
     WHERE p.owner_id = $1
     GROUP BY p.id ORDER BY p.created_at DESC`,
    [ownerId],
  );
  return result.rows;
}

export async function verificationTarget(ownerId: string, id: string) {
  const { rows } = await db.query<{
    domain: string;
    secret_hash: string;
    started: string;
  }>(
    `SELECT domain, secret_hash, clock_timestamp()::text AS started
     FROM relay_projects WHERE id = $1 AND owner_id = $2`,
    [id, ownerId],
  );
  return rows[0];
}

export async function saveCheck(
  ownerId: string,
  id: string,
  started: string,
  error: string | null,
) {
  // A slow earlier request must never undo a newer verification result.
  const { rows } = await db.query<Check>(
    `UPDATE relay_projects
     SET verification_error = CASE WHEN checked_at > $3 THEN verification_error ELSE $4 END,
         checked_at = GREATEST(checked_at, $3::timestamptz)
     WHERE id = $1 AND owner_id = $2
     RETURNING checked_at AS "checkedAt", verification_error AS "verificationError"`,
    [id, ownerId, started, error],
  );
  return rows[0];
}

export async function remove(ownerId: string, id: string) {
  const result = await db.query(
    "DELETE FROM relay_projects WHERE id = $1 AND owner_id = $2",
    [id, ownerId],
  );
  return result.rowCount === 1;
}
