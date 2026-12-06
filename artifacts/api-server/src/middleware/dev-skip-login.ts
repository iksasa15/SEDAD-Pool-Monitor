import { pool } from "@workspace/db";
import type { GrantIdentity } from "../services/grant-identity";
import { LEGACY_POOL_SCOPE, type AppPrincipal } from "./user-authorization";

/**
 * DEVELOPMENT ONLY: SEDAD_DEV_SKIP_LOGIN=1 replaces the Clerk session with the
 * first Owner/Admin user in the database, so the app can be used without
 * signing in. Refuses to start in production or in a published deployment.
 */
export function devSkipLoginEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.SEDAD_DEV_SKIP_LOGIN !== "1") return false;
  if (env.NODE_ENV === "production" || env.REPLIT_DEPLOYMENT) {
    throw new Error("SEDAD_DEV_SKIP_LOGIN is forbidden in production.");
  }
  return true;
}

export const DEV_SKIP_LOGIN_IDENTITY: GrantIdentity = Object.freeze({
  subject: "dev-skip-login",
  issuer: "https://dev-skip-login.invalid",
  environment: "development",
});

export async function devSkipLoginPrincipal(): Promise<AppPrincipal | null> {
  const result = await pool.query(
    `SELECT id AS "userId", name, role FROM users
      WHERE role IN ('Owner', 'Admin')
      ORDER BY CASE role WHEN 'Owner' THEN 0 ELSE 1 END, id
      LIMIT 1`,
  );
  const row = result.rows[0];
  return row ? { userId: row.userId, name: row.name, role: row.role, poolScope: LEGACY_POOL_SCOPE } : null;
}
