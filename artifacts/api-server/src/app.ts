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

const app: Express = express();
app.disable("etag");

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
app.use(CLERK_PROXY_PATH, clerkProxyMiddleware());
// Expo web uses the same-origin relay; native requests do not require CORS.
// Never grant arbitrary browser origins access to authenticated API responses.
app.use(cors({ origin: false }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

const browserOrigins = [
  process.env.REPLIT_DEV_DOMAIN,
  process.env.REPLIT_EXPO_DEV_DOMAIN,
  ...(process.env.REPLIT_DOMAINS?.split(",") ?? []),
].filter((host): host is string => Boolean(host)).map((host) => `https://${host}`);

const verifySession = clerkMiddleware((req) => ({
  publishableKey: publishableKeyFromHost(
    getClerkProxyHost(req) ?? "",
    process.env.CLERK_PUBLISHABLE_KEY,
  ),
  authorizedParties: browserOrigins,
}));
app.use((req, res, next) => {
  if ((req.method === "GET" && req.path === "/api/healthz") ||
      (req.method === "POST" && req.path === "/api/pool/sensor-readings")) {
    next();
    return;
  }
  verifySession(req, res, next);
});

app.use(
  "/api",
  (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  },
  (req, res, next) => {
    const deviceIngest = req.method === "POST" && req.path === "/pool/sensor-readings";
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
  userAuthorization({
    subject: (req) => getAuth(req).userId,
    findPrincipal,
  }),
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
