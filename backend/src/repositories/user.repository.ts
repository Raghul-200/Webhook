import { db } from "../config/database.js";
import type {
  User,
  SessionUser,
  StoredUser,
  Claims,
} from "../types/user.types.js";
async function one<T>(sql: string, params: unknown[]): Promise<T | undefined> {
  return (await db.query(sql, params)).rows[0];
}

export const create = (name: string, email: string, hash: string) =>
  one<SessionUser>(
    "INSERT INTO relay_users(name,email,password_hash) VALUES ($1,$2,$3) ON CONFLICT(email) DO NOTHING RETURNING id,name,email,session_version",
    [name, email, hash],
  );
export const byEmail = (email: string) =>
  one<StoredUser>("SELECT * FROM relay_users WHERE email=$1", [email]);
export const recordLogin = (id: string, version: number) =>
  one<SessionUser>(
    `UPDATE relay_users
     SET last_login_at = now(), login_count = login_count + 1
     WHERE id = $1 AND session_version = $2
     RETURNING id, name, email, session_version`,
    [id, version],
  );
export const current = ({ sub, v }: Claims) =>
  one<User>(
    "SELECT id,name,email FROM relay_users WHERE id=$1 AND session_version=$2",
    [sub, v],
  );
export const revoke = ({ sub, v }: Claims) =>
  db.query(
    "UPDATE relay_users SET session_version=session_version+1 WHERE id=$1 AND session_version=$2",
    [sub, v],
  );
