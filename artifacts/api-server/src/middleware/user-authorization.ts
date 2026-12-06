import type { RequestHandler } from "express";

export type AppPrincipal = {
  userId: string;
  name: string;
  role: string;
  poolScope: string;
};
export const LEGACY_POOL_SCOPE = "sedad-existing-pool";
export const sensorIncidentActionPath = /^\/pool\/devices\/[^/]+\/sensor-rules\/[^/]+\/incidents\/[^/]+\/actions$/;

// Explicit route allowlist: new APIs are denied until their policy is reviewed.
export function isUserAllowed(
  principal: AppPrincipal,
  method: string,
  path: string,
  body?: Record<string, unknown>,
): boolean {
  if (principal.poolScope !== LEGACY_POOL_SCOPE) return false;
  const owner = principal.role === "Owner" || principal.role === "Admin";
  const member = principal.role === "Member";
  if (!owner && !member) return false;
  if (method === "GET" && path === "/auth/me") return true;

  const userRoute = path.match(/^\/users\/([^/]+)(\/notification-preferences)?$/);
  if (userRoute) {
    let id: string;
    try { id = decodeURIComponent(userRoute[1]); } catch { return false; }
    // Even an owner cannot change another user's preferences/profile through
    // these personal endpoints, or grant privileges via the profile PATCH.
    if (id !== principal.userId) return false;
    if (method === "GET") return true;
    if (method !== "PATCH") return false;
    if (!userRoute[2] && body && ("role" in body || "email" in body)) return false;
    return true;
  }
  if (path === "/users") return owner && method === "GET";
  const reads = [
    /^\/pool\/safety-net\/(?:status|commands(?:\/[^/]+(?:\/history)?)?)$/,
    /^\/pool\/(?:status|vision-status|connections|devices|sensor-readings|esp32-telemetry|safety-net-activity|monitoring-status)$/,
    /^\/pool\/(?:devices|sensor-readings)\/[^/]+$/,
    /^\/pool\/devices\/[^/]+\/sensor-rules\/[^/]+\/incidents(?:\/[^/]+(?:\/history)?)?$/,
    /^\/alerts(?:\/[^/]+)?$/,
    /^\/(?:family-members|emergency-contacts)(?:\/[^/]+)?$/,
  ];
  if (method === "GET") return reads.some((pattern) => pattern.test(path));
  // Approved members may acknowledge an alert; actor identity is server-owned.
  if (method === "PATCH" && /^\/alerts\/[^/]+$/.test(path)) return true;
  if (!owner) return false;
  if (method === "POST") {
    return /^\/(?:family-members|emergency-contacts)$/.test(path)
      || path === "/alerts/test"
      || path === "/pool/safety-net/commands"
      || /^\/pool\/devices\/[^/]+\/safety-net-actions$/.test(path);
  }
  if (method === "PATCH") {
    return /^\/(?:family-members|emergency-contacts)\/[^/]+$/.test(path)
      || /^\/pool\/(?:devices|sensor-readings)\/[^/]+$/.test(path);
  }
  return method === "DELETE" && /^\/(?:family-members|emergency-contacts)\/[^/]+$/.test(path);
}

type Dependencies = {
  subject: (req: Parameters<RequestHandler>[0]) => string | null;
  findPrincipal: (subject: string, req: Parameters<RequestHandler>[0]) => Promise<AppPrincipal | null>;
  /** Trusted explicit sensor-action capability; absent denies, regardless of role. */
  authorizeSensorIncidentAction?: (principal: AppPrincipal, req: Parameters<RequestHandler>[0]) => Promise<boolean>;
};

export function userAuthorization({ subject, findPrincipal, authorizeSensorIncidentAction }: Dependencies): RequestHandler {
  return async (req, res, next) => {
    // These are the only API exemptions. The Pi route still runs its own
    // fail-closed device middleware; a user session is not a device credential.
    if ((req.method === "GET" && req.path === "/healthz") ||
        (req.method === "POST" && req.path === "/pool/sensor-readings")) {
      next();
      return;
    }
    try {
      const id = subject(req);
      if (!id) {
        res.status(401).json({ error: "Sign in is required.", code: "UNAUTHENTICATED" });
        return;
      }
      const principal = await findPrincipal(id, req);
      const explicitSensorAction = principal && principal.poolScope === LEGACY_POOL_SCOPE &&
        ["Owner", "Admin", "Member"].includes(principal.role) &&
        req.method === "POST" && sensorIncidentActionPath.test(req.path) &&
        authorizeSensorIncidentAction &&
        await authorizeSensorIncidentAction(principal, req) === true;
      if (!principal || (!explicitSensorAction && !isUserAllowed(principal, req.method, req.path, req.body))) {
        res.status(403).json({
          error: "This account is not approved for this pool or action.",
          code: "ACCESS_DENIED",
        });
        return;
      }
      res.locals.principal = principal;
      next();
    } catch {
      res.status(503).json({ error: "Access verification is unavailable. Try again.", code: "AUTH_UNAVAILABLE" });
    }
  };
}
