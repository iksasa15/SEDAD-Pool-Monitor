import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";

/** Separate from Replit's edge token: this key authorizes one ingestion device. */
export function deviceAuthentication(
  environment: () => Record<string, string | undefined> = () => process.env,
): RequestHandler {
  return (req, res, next) => {
    const env = environment();
    const expectedToken = env.SEDAD_DEVICE_TOKEN;
    const deviceId = env.SEDAD_DEVICE_ID?.trim();
    // Fail closed, including accidental weak/whitespace-padded configuration.
    if (!expectedToken || expectedToken.trim() !== expectedToken ||
        Buffer.byteLength(expectedToken) < 32 || !deviceId) {
      res.status(503).json({ error: "Device ingestion is not securely configured." });
      return;
    }
    const provided = req.get("X-SEDAD-Device-Token");
    if (!provided || provided.length > 4096 ||
        !timingSafeEqual(
          createHash("sha256").update(provided).digest(),
          createHash("sha256").update(expectedToken).digest(),
        )) {
      res.status(401).json({ error: "A valid device token is required." });
      return;
    }
    if (req.body?.deviceId !== deviceId) {
      res.status(403).json({ error: "Reading deviceId does not match the authenticated device." });
      return;
    }
    // Server-owned identity from the successfully verified credential binding.
    // Never construct it from request headers/body/query IDs.
    res.locals.authenticatedDevice = Object.freeze({ deviceId });
    next();
  };
}
