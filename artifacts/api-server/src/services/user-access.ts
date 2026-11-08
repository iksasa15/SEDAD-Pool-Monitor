import { pool } from "@workspace/db";
import type { AppPrincipal } from "../middleware/user-authorization";
import { verifiedGrantIdentity, type GrantIdentity } from "./grant-identity";

export async function findPrincipal(identity: GrantIdentity): Promise<AppPrincipal | null> {
  const expected = verifiedGrantIdentity(identity.subject, identity.issuer, process.env.CLERK_PUBLISHABLE_KEY,
    process.env.NODE_ENV === "production");
  if (!expected || expected.environment !== identity.environment) return null;
  const result = await pool.query(
    `SELECT u.id AS "userId", u.name, u.role, g.pool_scope AS "poolScope", g.revoked_at
       FROM scoped_access_grants g JOIN users u ON u.id = g.user_id
      WHERE g.clerk_subject = $1 AND g.issuer = $2 AND g.environment = $3`,
    [identity.subject, identity.issuer, identity.environment],
  );
  // A revoked scoped grant must never reactivate through a legacy fallback.
  if (result.rows.length) return result.rows[0].revoked_at ? null : result.rows[0];
  if (identity.environment !== "development" || process.env.NODE_ENV === "production") return null;
  const legacy = await pool.query(
    `SELECT u.id AS "userId", u.name, u.role, g.pool_scope AS "poolScope"
       FROM user_access_grants g JOIN users u ON u.id = g.user_id
      WHERE g.clerk_subject = $1 AND g.revoked_at IS NULL`,
    [identity.subject],
  );
  return legacy.rows[0] ?? null;
}
