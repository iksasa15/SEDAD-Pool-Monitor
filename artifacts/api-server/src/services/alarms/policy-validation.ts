import type { AlarmPolicy } from "./types";

/** Returns approval blockers; never fills in missing safety settings. */
export function policyErrors(policy: AlarmPolicy, now: number): string[] {
  const errors: string[] = [];
  const text = (s: unknown) => typeof s === "string" && s.trim().length > 0;
  const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
  if (![policy.id, policy.poolScope, policy.deviceId, policy.ruleKey].every(text))
    errors.push("Rule identity is required.");
  if (!Number.isSafeInteger(policy.revision) || policy.revision < 1)
    errors.push("A positive policy revision is required.");
  if (policy.state !== "Approved" || !text(policy.approvedBy) ||
      !finite(policy.approvedAt) || policy.approvedAt > now)
    errors.push("Explicit policy approval is required.");
  for (const value of [policy.triggerDurationMs, policy.recoveryDurationMs]) {
    if (!Number.isSafeInteger(value) || value < 0) errors.push("Invalid persistence duration.");
  }
  for (const value of [policy.triggerSamples, policy.recoverySamples, policy.maxSampleGapMs]) {
    if (!Number.isSafeInteger(value) || value < 1) errors.push("Positive sample counts/gap are required.");
  }
  if (!policy.validDiagnostics.length || !policy.validDiagnostics.every(text) ||
      !policy.faultDiagnostics.every(text) ||
      new Set([...policy.validDiagnostics, ...policy.faultDiagnostics]).size !==
        policy.validDiagnostics.length + policy.faultDiagnostics.length)
    errors.push("Explicit, disjoint diagnostic mappings are required.");
  const unit = { temperature: "°C", tds: "ppm", "water-level": "m" }[policy.metric];
  if (!unit || unit !== policy.unit) errors.push("Metric and unit do not match.");
  if (!["threshold", "sensor-fault", "stale", "missing"].includes(policy.kind) ||
      !["Warning", "Danger"].includes(policy.severity)) errors.push("Invalid rule kind/severity.");
  if (policy.kind === "threshold") {
    if (!finite(policy.trip) || !finite(policy.recover) ||
        !["high", "low"].includes(policy.direction ?? "")) {
      errors.push("Explicit threshold direction and boundaries are required.");
    } else if (policy.direction === "high" ? policy.recover >= policy.trip : policy.recover <= policy.trip) {
      errors.push("Recovery must provide a nonzero hysteresis band.");
    }
    if (policy.metric === "water-level") {
      const c = policy.calibration;
      if (!c || c.deviceId !== policy.deviceId || !text(c.id) || !text(c.installationId) ||
          !text(c.approvedBy) || !finite(c.approvedAt) || c.approvedAt > now ||
          !finite(c.expiresAt) || c.expiresAt <= now ||
          !finite(c.scale) || c.scale === 0 || !finite(c.offset) ||
          !finite(c.inputMin) || !finite(c.inputMax) || c.inputMin >= c.inputMax ||
          !finite(c.uncertaintyMetres) || c.uncertaintyMetres < 0 ||
          !["distance", "water_depth"].includes(c.inputField) ||
          !["cm", "m"].includes(c.inputUnit) || c.outputUnit !== "m")
        errors.push("A current, device-specific approved calibration is required.");
    }
  }
  return errors;
}
