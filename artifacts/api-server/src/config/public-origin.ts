import { isIP } from "node:net";
import type { RequestHandler } from "express";

export function publicOrigin(value: string): string {
  const url = new URL(value.includes("://") ? value : `https://${value}`);
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      url.pathname !== "/" || url.search || url.hash || isIP(url.hostname) ||
      !url.hostname.includes(".") || /(^|\.)(localhost|local|invalid|test)$/.test(url.hostname) ||
      url.hostname.endsWith(".replit.dev") || url.hostname.endsWith(".clerk.accounts.dev")) {
    throw new Error("A canonical public HTTPS origin is required; development/local URLs are forbidden.");
  }
  return url.origin;
}

export function allowedOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const production = env.NODE_ENV === "production";
  if (production) {
    const hosts = [...(env.REPLIT_DOMAINS?.split(",") ?? []), env.REPLIT_INTERNAL_APP_DOMAIN].filter(Boolean) as string[];
    if (!hosts.length) throw new Error("Production published domain is missing; no development fallback is permitted.");
    return [...new Set(hosts.map(publicOrigin))];
  }
  return [
    env.REPLIT_DEV_DOMAIN, env.REPLIT_EXPO_DEV_DOMAIN,
  ].filter(Boolean).map(host => `https://${host}`).concat([
    "http://127.0.0.1:18115", "http://localhost:18115",
  ]);
}

export function productionBoundary(origins: string[], production: boolean): RequestHandler {
  return (req, res, next) => {
    // Startup probes carry no data/credentials and must not wake PostgreSQL.
    if (!production || (req.method === "GET" && req.path === "/api/healthz")) return next();
    const forwarded = req.headers["x-forwarded-host"];
    const host = forwarded ?? req.headers.host;
    const proto = req.headers["x-forwarded-proto"];
    const origin = req.get("origin");
    let canonical: string | undefined;
    try {
      if (typeof host === "string" && !host.includes(",") &&
          (!proto || proto === "https")) canonical = publicOrigin(`https://${host}`);
    } catch { /* fixed error below; never reflect untrusted hosts */ }
    if (!canonical || !origins.includes(canonical) || (origin && !origins.includes(origin))) {
      res.status(403).json({ error: "This host or origin is not permitted.", code: "ACCESS_DENIED" });
      return;
    }
    req.headers["x-forwarded-host"] = new URL(canonical).host;
    req.headers["x-forwarded-proto"] = "https";
    next();
  };
}
