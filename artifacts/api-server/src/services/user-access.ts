import { pool } from "@workspace/db";
import type { AppPrincipal } from "../middleware/user-authorization";

export async function findPrincipal(subject: string): Promise<AppPrincipal | null> {
  const result = await pool.query(
    `SELECT u.id AS "userId", u.name, u.role, g.pool_scope AS "poolScope"
       FROM user_access_grants g JOIN users u ON u.id = g.user_id
      WHERE g.clerk_subject = $1 AND g.revoked_at IS NULL`,
    [subject],
  );
  return result.rows[0] ?? null;
}
