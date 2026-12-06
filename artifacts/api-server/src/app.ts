import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { clerkMiddleware, getAuth } from "@clerk/express";
import { publishableKeyFromHost } from "@clerk/shared/keys";
import { CLERK_PROXY_PATH, clerkProxyMiddleware, getClerkProxyHost } from "./middlewares/clerkProxyMiddleware";
import { userAuthorization } from "./middleware/user-authorization";
import { findPrincipal } from "./services/user-access";
import { SensorDeviceScopeError } from "./repositories/sensor-device-scope";
import { allowedOrigins, productionBoundary } from "./config/public-origin";
import { requestLimit } from "./middleware/request-limits";
import { verifiedGrantIdentity } from "./services/grant-identity";
import { bindSensorIncidentAccess } from "./services/alarms/sensor-incident-access";
import { bindMotorApiAccess } from "./services/motors/api/access";
import { motorJsonError } from "./routes/safety-net-commands";
import { motorRuntime, motorRuntimeWasConfigured } from "./services/motors/api/runtime-slot";
import { isMotorApiPath, motorSessionAuthorization, motorRuntimeBoundary } from "./middleware/motor-session-authorization";
import { DEV_SKIP_LOGIN_IDENTITY, devSkipLoginEnabled, devSkipLoginPrincipal } from "./middleware/dev-skip-login";
import { principalForEmail, supabaseGrantIdentity, supabaseOrigin, supabaseTokenVerifier, type SupabaseIdentity } from "./middleware/supabase-auth";
import { pool } from "@workspace/db";

const app: Express = express();
app.disable("etag");
const production = process.env.NODE_ENV === "production";
const browserOrigins = allowedOrigins();
// SUPABASE_URL switches sign-in verification from Clerk to Supabase Auth.
const supabase = supabaseOrigin();
const verifySupabaseToken = supabase ? supabaseTokenVerifier(supabase) : null;
if (production && !supabase && (!process.env.CLERK_PUBLISHABLE_KEY?.startsWith("pk_live_") ||
    !process.env.CLERK_SECRET_KEY?.startsWith("sk_live_"))) {
  throw new Error("Managed production Clerk configuration is required. Development credentials are forbidden.");
}
// Development only; throws at startup if enabled in production.
const devSkipLogin = devSkipLoginEnabled();
if (devSkipLogin) logger.warn("SEDAD_DEV_SKIP_LOGIN=1: sign-in is bypassed (development only).");
else if (supabase) logger.info({ supabase }, "Sign-in is verified with Supabase Auth.");

app.use(
  pinoHttp({
    logger,
    redact: ["req.headers.authorization", 'req.headers["x-sedad-device-token"]', "req.headers.cookie", 'res.headers["set-cookie"]'],
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(productionBoundary(browserOrigins, production));
app.use((req, res, next) => req.path === "/api/healthz" ? next() : generalLimit(req, res, next));
const generalLimit = requestLimit(1200);
app.use(CLERK_PROXY_PATH, requestLimit(300), clerkProxyMiddleware());
// Expo web uses the same-origin relay; native requests do not require CORS.
// Never grant arbitrary browser origins access to authenticated API responses.
app.use(cors({ origin: false }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(motorJsonError);

const verifySession = clerkMiddleware((req) => ({
  publishableKey: publishableKeyFromHost(
    getClerkProxyHost(req) ?? "",
    process.env.CLERK_PUBLISHABLE_KEY,
  ),
  authorizedParties: browserOrigins,
}));
app.use((req, res, next) => {
  if ((req.method === "GET" && req.path === "/api/healthz") ||
      (req.method === "POST" && ["/api/pool/sensor-readings", "/api/pool/esp32-telemetry", "/api/pool/vision-status"].includes(req.path)) ||
      devSkipLogin) {
    next();
    return;
  }
  if (verifySupabaseToken) {
    verifySupabaseToken(req.get("authorization"))
      .then((identity) => { res.locals.supabaseIdentity = identity; next(); })
      .catch(next);
    return;
  }
  verifySession(req, res, next);
});

const deviceLimit = requestLimit(180);
const sessionLimit = requestLimit(180, 60_000, req =>
  (devSkipLogin ? DEV_SKIP_LOGIN_IDENTITY.subject
    : supabase ? (req.res?.locals.supabaseIdentity as SupabaseIdentity | null | undefined)?.subject
    : getAuth(req).userId) ?? req.socket.remoteAddress ?? "unknown");
app.use(
  "/api",
  (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  },
  motorRuntimeBoundary,
  (req, res, next) => {
    const deviceIngest = req.method === "POST" && ["/pool/sensor-readings", "/pool/esp32-telemetry", "/pool/vision-status"].includes(req.path);
    const mutation = !["GET", "HEAD", "OPTIONS"].includes(req.method);
    if (!deviceIngest && mutation && (
      (req.get("origin") && !browserOrigins.includes(req.get("origin")!)) ||
      (!req.get("authorization") && !req.get("origin") && req.headers.cookie)
    )) {
      res.status(403).json({ error: "This request origin is not permitted.", code: "ACCESS_DENIED" });
      return;
    }
    next();
  },
  (req, res, next) => {
    if (req.method === "GET" && req.path === "/healthz") return next();
    if (req.method === "POST" && ["/pool/sensor-readings", "/pool/esp32-telemetry", "/pool/vision-status"].includes(req.path)) return deviceLimit(req, res, next);
    return sessionLimit(req, res, next);
  },
  (req, res, next) => {
    if (req.method === "POST" && ["/pool/sensor-readings", "/pool/esp32-telemetry", "/pool/vision-status"].includes(req.path)) return next();
    if (devSkipLogin) {
      return userAuthorization({
        subject: () => DEV_SKIP_LOGIN_IDENTITY.subject,
        findPrincipal: async () => {
          const principal = await devSkipLoginPrincipal();
          if (principal) {
            res.locals.sensorIncidentAccess = bindSensorIncidentAccess(DEV_SKIP_LOGIN_IDENTITY, principal);
            res.locals.motorApiAccess = bindMotorApiAccess(DEV_SKIP_LOGIN_IDENTITY, principal);
          }
          return principal;
        },
      })(req, res, next);
    }
    if (supabase) {
      return userAuthorization({
        subject: () => (res.locals.supabaseIdentity as SupabaseIdentity | null | undefined)?.subject ?? null,
        findPrincipal: async () => {
          const identity = res.locals.supabaseIdentity as SupabaseIdentity | null | undefined;
          if (!identity) return null;
          const principal = await principalForEmail(pool, identity.email);
          if (principal) {
            const grant = supabaseGrantIdentity(identity, production);
            res.locals.sensorIncidentAccess = bindSensorIncidentAccess(grant, principal);
            res.locals.motorApiAccess = bindMotorApiAccess(grant, principal);
          }
          return principal;
        },
      })(req, res, next);
    }
    const runtime = motorRuntime();
    if (motorRuntimeWasConfigured() && (isMotorApiPath(req.path) || req.path === "/auth/me")) {
      return motorSessionAuthorization({
        publishableKey: process.env.CLERK_PUBLISHABLE_KEY, production,
        findPrincipal: identity => {
          if (!runtime) throw new Error("MOTOR_RUNTIME_CLOSED");
          return runtime.findPrincipal(identity);
        },
      })(req, res, next);
    }
    return userAuthorization({
      subject: (req) => getAuth(req).userId,
      findPrincipal: async (subject, req) => {
        const identity = verifiedGrantIdentity(subject, getAuth(req).sessionClaims?.iss,
          process.env.CLERK_PUBLISHABLE_KEY, production);
        if (!identity) return null;
        const principal = await findPrincipal(identity);
        if (principal) {
          res.locals.sensorIncidentAccess = bindSensorIncidentAccess(identity, principal);
          res.locals.motorApiAccess = bindMotorApiAccess(identity, principal);
        }
        return principal;
      },
    })(req, res, next);
  },
  (req, res, next) => {
    if (req.method === "GET" && req.path === "/auth/me") {
      res.json(res.locals.principal);
      return;
    }
    next();
  },
  router,
);

app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (error instanceof SensorDeviceScopeError) {
    res.status(error.status).json({ error: error.message, code: error.code });
    return;
  }
  res.status(500).json({ error: "The request could not be completed." });
});

export default app;
