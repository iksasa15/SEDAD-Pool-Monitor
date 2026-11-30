import type { AppPrincipal } from "../middleware/user-authorization";
import { verifiedGrantIdentity, type GrantIdentity } from "./grant-identity";

export interface PrincipalQuery {
  query(text: string, values: unknown[]): Promise<{ rows: Record<string, any>[] }>;
}
/** Same grant resolution for the ordinary backend and private motor runtime.
 * No pool creation, environment access, email inference or grant writes. */
export async function lookupPrincipal(
  database: PrincipalQuery, identity: GrantIdentity,
  publishableKey: string | undefined, production: boolean,
): Promise<AppPrincipal | null> {
  const expected = verifiedGrantIdentity(identity.subject, identity.issuer, publishableKey, production);
  if (!expected || expected.environment !== identity.environment) return null;
  const result = await database.query(
    `SELECT u.id AS "userId", u.name, u.role, g.pool_scope AS "poolScope", g.revoked_at
       FROM scoped_access_grants g JOIN users u ON u.id = g.user_id
      WHERE g.clerk_subject = $1 AND g.issuer = $2 AND g.environment = $3`,
    [identity.subject, identity.issuer, identity.environment],
  );
  // A revoked/ambiguous scoped result must never reactivate through fallback.
  if (result.rows.length)
    return result.rows.length === 1 && !result.rows[0].revoked_at ? result.rows[0] as AppPrincipal : null;
  if (identity.environment !== "development" || production) return null;
  const legacy = await database.query(
    `SELECT u.id AS "userId", u.name, u.role, g.pool_scope AS "poolScope"
       FROM user_access_grants g JOIN users u ON u.id = g.user_id
      WHERE g.clerk_subject = $1 AND g.revoked_at IS NULL`,
    [identity.subject],
  );
  return legacy.rows.length === 1 ? legacy.rows[0] as AppPrincipal : null;
}
