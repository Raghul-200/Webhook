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
    domain: string | null;
    version: number;
    secret_hash: string;
    started: string;
  }>(
    `SELECT domain, target_version AS version,secret_hash, clock_timestamp()::text AS started
     FROM relay_projects WHERE id = $1 AND owner_id = $2`,
    [id, ownerId],
  );
  return rows[0];
}

export async function saveCheck(
  ownerId: string,
  id: string,
  started: string,
  version: number,
  error: string | null,
) {
  // A slow earlier request must never undo a newer verification result.
  const { rows } = await db.query<Check>(
    `UPDATE relay_projects
     SET verification_error = CASE WHEN checked_at > $3 THEN verification_error ELSE $4 END,
         checked_at = GREATEST(checked_at, $3::timestamptz)
     WHERE id = $1 AND owner_id = $2 AND target_version=$5 AND domain IS NOT NULL
     RETURNING checked_at AS "checkedAt", verification_error AS "verificationError"`,
    [id, ownerId, started, error, version],
  );
  return rows[0];
}

type Saved = ProjectInput &
  Check & { id: string; engine_id: string | null; version: number };
export async function edit(
  ownerId: string,
  id: string,
  validate: (current: Saved) => ProjectInput,
  synchronize: (current: Saved, input: ProjectInput) => void | Promise<void>,
) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const {
      rows: [current],
    } = await client.query<Saved>(
      `SELECT id,organization_name AS "organizationName",domain,engine_id,target_version AS version,
              checked_at AS "checkedAt",verification_error AS "verificationError"
       FROM relay_projects WHERE id=$1 AND owner_id=$2 FOR UPDATE`,
      [id, ownerId],
    );
    if (!current) {
      await client.query("ROLLBACK");
      return;
    }
    const previous = await client.query<{ url: string }>(
      "SELECT url FROM relay_endpoints WHERE project_id=$1 ORDER BY position",
      [id],
    );
    current.endpoints = previous.rows.map((row) => row.url);
    const input = validate(current);
    const changed =
      JSON.stringify(input.endpoints) !== JSON.stringify(current.endpoints);
    const {
      rows: [check],
    } = await client.query<Check>(
      `UPDATE relay_projects SET organization_name=$3,domain=$4,
        checked_at=CASE WHEN domain=$4 THEN checked_at END,
        verification_error=CASE WHEN domain=$4 THEN verification_error END,
        target_version=target_version+1
       WHERE id=$1 AND owner_id=$2 RETURNING checked_at AS "checkedAt",verification_error AS "verificationError"`,
      [id, ownerId, input.organizationName, input.domain],
    );
    if (changed) {
      await client.query("DELETE FROM relay_endpoints WHERE project_id=$1", [
        id,
      ]);
      await client.query(
        `INSERT INTO relay_endpoints(project_id,position,url)
        SELECT $1,position,url FROM unnest($2::text[]) WITH ORDINALITY AS ep(url,position)`,
        [id, input.endpoints],
      );
    }
    if (current.engine_id) await synchronize(current, input);
    await client.query("COMMIT");
    return { id, ...input, ...check };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function remove(
  ownerId: string,
  id: string,
  installation: string | null,
) {
  const result = await db.query(
    "DELETE FROM relay_projects WHERE id = $1 AND owner_id = $2 AND engine_id IS NOT DISTINCT FROM $3::uuid",
    [id, ownerId, installation],
  );
  return result.rowCount === 1;
}
