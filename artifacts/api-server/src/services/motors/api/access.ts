import type { AppPrincipal } from "../../../middleware/user-authorization";
import { LEGACY_POOL_SCOPE } from "../../../middleware/user-authorization";
import type { GrantIdentity } from "../../grant-identity";
import { isId } from "../simulation/model";

export interface MotorApiAccess {
  readonly identity: Readonly<GrantIdentity>;
  readonly principal: Readonly<AppPrincipal>;
}
const issued = new WeakSet<object>();

/** Server boundary only: app.ts calls AFTER verifiedGrantIdentity(getAuth claims)
 * and current findPrincipal(). Request JSON and stored actors are never inputs. */
export function bindMotorApiAccess(identity: GrantIdentity, principal: AppPrincipal): MotorApiAccess | null {
  if (!identity.subject || !identity.issuer ||
      !["development", "production"].includes(identity.environment) ||
      principal.poolScope !== LEGACY_POOL_SCOPE ||
      !["Owner", "Admin", "Member"].includes(principal.role) || !isId(principal.userId)) return null;
  const access = Object.freeze({
    identity: Object.freeze({ ...identity }), principal: Object.freeze({ ...principal }),
  });
  issued.add(access);
  return access;
}
export function isMotorApiAccess(value: unknown): value is MotorApiAccess {
  return typeof value === "object" && value !== null && issued.has(value);
}
