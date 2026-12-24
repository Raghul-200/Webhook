import pg from "pg";
import { env } from "./env.js";
import { readFile } from "node:fs/promises";
export const db = new pg.Pool({ connectionString: env.DATABASE_URL });
db.on("error", (err) => console.error(err.message));
export async function initialize() {
  await db.query(
    await readFile(
      new URL(
        "../../src/db/migrations/001_initial_schema.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
}
