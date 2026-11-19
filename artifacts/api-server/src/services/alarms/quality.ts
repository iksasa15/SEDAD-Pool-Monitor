import type { Esp32TelemetryInput } from "@workspace/api-zod";
import type { AlarmPolicy, Observation, Quality } from "./types";
import { validatePolicy } from "./policy-validation";

export interface FreshnessPolicy {
  enrolledAt: number;
  startupGraceMs: number;
  staleAfterMs: number;
  missingAfterMs: number;
}

/** Receipt freshness only. lastValidAt is never updated by rejected packets. */
export function receiptQuality(
  policy: FreshnessPolicy, lastValidAt: number | null, now: number,
): Quality {
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) return "Unknown";
  if (![policy.enrolledAt, now].every(Number.isFinite) ||
      ![policy.startupGraceMs, policy.staleAfterMs, policy.missingAfterMs]
        .every(n => Number.isSafeInteger(n) && n >= 0) ||
      policy.staleAfterMs <= 0 || policy.missingAfterMs <= policy.staleAfterMs ||
      now < policy.enrolledAt) return "Unknown";
  if (lastValidAt === null) {
    return now - policy.enrolledAt >= policy.startupGraceMs ? "Missing" : "Unknown";
  }
  if (!Number.isFinite(lastValidAt) || lastValidAt > now || lastValidAt < policy.enrolledAt)
    return "Unknown";
  const age = now - lastValidAt;
  return age >= policy.missingAfterMs ? "Missing" : age >= policy.staleAfterMs ? "Stale" : "Valid";
}

export function observationFromTelemetry(
  input: unknown, packet: Esp32TelemetryInput,
  meta: { id: string; sequence: number; receivedAt: number },
): Observation {
  const base = { id: meta.id, sequence: meta.sequence, at: meta.receivedAt };
  const validation = validatePolicy(input, meta.receivedAt);
  if (!validation.valid)
    return { ...base, quality: "Unknown", value: null, unavailableReason: "invalid-policy" };
  const policy: AlarmPolicy = validation.policy;
  if (packet.deviceId !== policy.deviceId) return { ...base, quality: "Unknown", value: null };
  const diagnostic = policy.metric === "temperature" ? packet.temperature_status
    : policy.metric === "tds" ? packet.tds_status : packet.distance_status;
  if (policy.faultDiagnostics.includes(diagnostic))
    return { ...base, quality: "Fault", value: null };
  if (!policy.validDiagnostics.includes(diagnostic))
    return { ...base, quality: "Unknown", value: null };
  let value: number | null = policy.metric === "temperature" ? packet.temperature
    : policy.metric === "tds" ? packet.tds : null;
  if (policy.metric === "water-level" && policy.calibration) {
    const c = policy.calibration;
    const raw = packet[c.inputField];
    if (raw !== null && Number.isFinite(raw) && raw >= c.inputMin && raw <= c.inputMax)
      value = raw * c.scale + c.offset;
  }
  return { ...base, quality: typeof value === "number" && Number.isFinite(value) ? "Valid" : "Unknown",
    value: typeof value === "number" && Number.isFinite(value) ? value : null };
}
