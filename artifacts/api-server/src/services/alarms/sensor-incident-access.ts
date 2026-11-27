import type { AppPrincipal } from "../../middleware/user-authorization";
import { LEGACY_POOL_SCOPE } from "../../middleware/user-authorization";
import type { GrantIdentity } from "../grant-identity";
import type { RuleContext, VerifiedActorProvenance } from "./persistence-types";

export interface SensorIncidentAccess {
  readonly actor: VerifiedActorProvenance;
  readonly poolScope: typeof LEGACY_POOL_SCOPE;
}
const issued = new WeakSet<object>();
/**
 * SERVER TRUST BOUNDARY ONLY. app.ts calls this only after getAuth's verified
 * claims pass verifiedGrantIdentity AND findPrincipal returns the current grant.
 * Never call with request JSON, decoded JWTs or historical actor snapshots.
 */
export function bindSensorIncidentAccess(
  identity: GrantIdentity, principal: AppPrincipal,
): SensorIncidentAccess | null {
  if (principal.poolScope !== LEGACY_POOL_SCOPE ||
      !["Owner", "Admin", "Member"].includes(principal.role) ||
      !principal.userId || !identity.subject || !identity.issuer ||
      !["development", "production"].includes(identity.environment)) return null;
  const access = Object.freeze({
    poolScope: LEGACY_POOL_SCOPE,
    actor: Object.freeze({
      environment: identity.environment, issuer: identity.issuer, subject: identity.subject,
      internalUserId: principal.userId, role: principal.role,
    }) as VerifiedActorProvenance,
  });
  issued.add(access);
  return access;
}
export function isSensorIncidentAccess(value: unknown): value is SensorIncidentAccess {
  return typeof value === "object" && value !== null && issued.has(value);
}
/** A distinct trusted capability, never inferred from role or legacy-alert rights. */
export type SensorIncidentActionPermission = (
  access: SensorIncidentAccess, context: RuleContext, action: "acknowledge" | "false-alarm",
) => Promise<boolean>;
