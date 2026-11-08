import type { RequestHandler } from "express";

/** Per-process fixed-window limiter; bounded memory, no credentials as keys.
 * Replica-local by design: cap replica count, or use an approved shared store.
 */
export function requestLimit(
  limit: number, windowMs = 60_000,
  key: (req: Parameters<RequestHandler>[0]) => string = req => req.socket.remoteAddress ?? "unknown",
  clock = Date.now, capacity = 10_000,
): RequestHandler {
  const buckets = new Map<string, { count: number; until: number }>();
  let sweepAt = 0;
  return (req, res, next) => {
    const now = clock();
    if (now >= sweepAt) {
      for (const [id, bucket] of buckets) if (now >= bucket.until) buckets.delete(id);
      sweepAt = now + windowMs;
    }
    const id = key(req);
    let bucket = buckets.get(id);
    if (bucket && now >= bucket.until) { buckets.delete(id); bucket = undefined; }
    if (!bucket && buckets.size < capacity) {
      bucket = { count: 0, until: now + windowMs };
      buckets.set(id, bucket);
    }
    if (!bucket || ++bucket.count > limit) {
      res.setHeader("Retry-After", Math.max(1, Math.ceil(((bucket?.until ?? now + windowMs) - now) / 1000)));
      res.status(429).json({ error: "Too many requests. Please retry later.", code: "RATE_LIMITED" });
      return;
    }
    next();
  };
}
