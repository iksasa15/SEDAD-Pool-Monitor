import { getAuth } from "@clerk/express";
import { userAuthorization, type AppPrincipal } from "./user-authorization";
import { verifiedGrantIdentity, type GrantIdentity } from "../services/grant-identity";
import { bindMotorApiAccess } from "../services/motors/api/access";
import { motorRuntimeWasConfigured } from "../services/motors/api/runtime-slot";
import type { RequestHandler } from "express";

export const isMotorApiPath = (path: string) => /^\/pool\/safety-net(?:\/|$)/.test(path);

/** Isolated runtime must not route incidental mobile polling, telemetry or old
 * command endpoints to an operational database. Default mode is unchanged.
 * Sticky after shutdown: never fall back to operational authorization. */
export const motorRuntimeBoundary: RequestHandler = (req, res, next) => {
  if (motorRuntimeWasConfigured() && !isMotorApiPath(req.path) &&
      !(req.method === "GET" && ["/healthz", "/auth/me"].includes(req.path))) {
    res.status(503).json({ error: "Only the isolated motor simulation API is available.", code: "SIMULATION_ONLY_RUNTIME" });
    return;
  }
  next();
};

/** MUST follow the existing clerkMiddleware. No injected subject, decoded JWT,
 * historical actor or test-provider identity path exists in this middleware. */
export function motorSessionAuthorization(options: {
  publishableKey: string | undefined;
  production: boolean;
  findPrincipal: (identity: GrantIdentity) => Promise<AppPrincipal | null>;
}) {
  return userAuthorization({
    subject: req => getAuth(req).userId,
    findPrincipal: async (subject, req) => {
      const identity = verifiedGrantIdentity(subject, getAuth(req).sessionClaims?.iss,
        options.publishableKey, options.production);
      if (!identity) return null;
      const principal = await options.findPrincipal(identity);
      if (principal && req.res) req.res.locals.motorApiAccess = bindMotorApiAccess(identity, principal);
      return principal;
    },
  });
}
