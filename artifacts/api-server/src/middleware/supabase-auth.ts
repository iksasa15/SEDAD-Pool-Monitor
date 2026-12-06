import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { GrantIdentity } from "../services/grant-identity";
import { LEGACY_POOL_SCOPE, type AppPrincipal } from "./user-authorization";

export type SupabaseIdentity = { subject: string; email: string; issuer: string };

/** SUPABASE_URL switches the API to Supabase Auth. Must be a bare HTTPS origin. */
export function supabaseOrigin(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.SUPABASE_URL?.trim();
  if (!raw) return null;
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
      (url.pathname !== "/" && url.pathname !== "")) {
    throw new Error("SUPABASE_URL must be the project's HTTPS origin, e.g. https://<ref>.supabase.co");
  }
  return url.origin;
}

/**
 * Verifies a Supabase session token (Authorization: Bearer) against the
 * project's published signing keys. Supabase only issues sessions to accounts
 * whose email is confirmed (when confirmation is enabled), and anonymous
 * sessions are refused here.
 */
export function supabaseTokenVerifier(origin: string, keys?: JWTVerifyGetKey) {
  const issuer = `${origin}/auth/v1`;
  const jwks = keys ?? createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
  return async (authorization: string | undefined): Promise<SupabaseIdentity | null> => {
    const match = authorization?.match(/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/);
    if (!match) return null;
    try {
      const { payload } = await jwtVerify(match[1], jwks, {
        issuer, audience: "authenticated", algorithms: ["ES256", "RS256"],
      });
      if (typeof payload.sub !== "string" || !payload.sub ||
          typeof payload.email !== "string" || !payload.email ||
          payload.role !== "authenticated" || payload.is_anonymous === true) return null;
      return { subject: payload.sub, email: payload.email.trim().toLowerCase(), issuer };
    } catch {
      return null;
    }
  };
}

export function supabaseGrantIdentity(identity: SupabaseIdentity, production: boolean): GrantIdentity {
  return { subject: identity.subject, issuer: identity.issuer, environment: production ? "production" : "development" };
}

export interface PrincipalQuery {
  query(text: string, values: unknown[]): Promise<{ rows: Record<string, any>[] }>;
}

/**
 * Pool access is still granted by the pool database, not by signing up: the
 * verified email must match exactly one row in users. Unknown emails get 403
 * ("Pool access pending") until an owner adds them.
 */
export async function principalForEmail(database: PrincipalQuery, email: string): Promise<AppPrincipal | null> {
  const result = await database.query(
    `SELECT id AS "userId", name, role FROM users WHERE lower(email) = $1`,
    [email],
  );
  if (result.rows.length !== 1) return null;
  const row = result.rows[0];
  return { userId: row.userId, name: row.name, role: row.role, poolScope: LEGACY_POOL_SCOPE };
}
