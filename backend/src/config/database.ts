import pg from "pg";
import { env } from "./env.js";
import { readFile } from "node:fs/promises";
export const db = new pg.Pool({ connectionString: env.DATABASE_URL });
db.on("error", (err) => console.error(err.message));
export async function initialize() {
  for (const file of [
    "001_initial_schema.sql",
    "002_login_activity.sql",
    "003_projects.sql",
    "004_domain_verification.sql",
    "005_engine.sql",
    "006_service_targets.sql",
    "007_hookbridge.sql",
  ]) {
    const url = new URL("../../src/db/migrations/" + file, import.meta.url);
    await db.query(await readFile(url, "utf8"));
  }
  const { rows } = await db.query(
    "SELECT current_database() AS database, count(*) AS accounts FROM relay_users",
  );
  console.info(
    `[database] Connected to ${rows[0].database} | Registered accounts: ${rows[0].accounts}`,
  );
}
