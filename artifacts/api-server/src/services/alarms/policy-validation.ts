import type { AlarmPolicy } from "./types";

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (s: unknown): s is string => typeof s === "string" && s.trim().length > 0;
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const integer = (n: unknown): n is number => finite(n) && Number.isSafeInteger(n);
const texts = (value: unknown): value is string[] =>
  Array.isArray(value) && Array.from(value).every(text);

/** Runtime JSON boundary. Returns blockers, including shape errors; supplies no defaults. */
export function policyErrors(input: unknown, now: number): string[] {
  const errors: string[] = [];
  if (!record(input)) return ["Policy must be an object."];
  const policy = input;
  if (!finite(now)) errors.push("A finite validation timestamp is required.");
  if (![policy.id, policy.poolScope, policy.deviceId, policy.ruleKey].every(text))
    errors.push("Rule identity is required.");
  if (!integer(policy.revision) || policy.revision < 1)
    errors.push("A positive policy revision is required.");
  if (policy.state !== "Approved" || !text(policy.approvedBy) ||
      !finite(policy.approvedAt) || policy.approvedAt > now)
    errors.push("Explicit policy approval is required.");
  for (const value of [policy.triggerDurationMs, policy.recoveryDurationMs]) {
    if (!integer(value) || value < 0) errors.push("Invalid persistence duration.");
  }
  for (const value of [policy.triggerSamples, policy.recoverySamples, policy.maxSampleGapMs]) {
    if (!integer(value) || value < 1) errors.push("Positive sample counts/gap are required.");
  }
  if (!texts(policy.validDiagnostics) || !policy.validDiagnostics.length ||
      !texts(policy.faultDiagnostics) ||
      new Set([...policy.validDiagnostics, ...policy.faultDiagnostics]).size !==
        policy.validDiagnostics.length + policy.faultDiagnostics.length)
    errors.push("Explicit, disjoint diagnostic mappings are required.");
  const unit = policy.metric === "temperature" ? "°C" : policy.metric === "tds" ? "ppm"
    : policy.metric === "water-level" ? "m" : null;
  if (!unit || unit !== policy.unit) errors.push("Metric and unit do not match.");
  if (!["threshold", "sensor-fault", "stale", "missing"].some(kind => kind === policy.kind) ||
      !["Warning", "Danger"].some(severity => severity === policy.severity))
    errors.push("Invalid rule kind/severity.");
  if (!(policy.direction === null || policy.direction === "high" || policy.direction === "low") ||
      !(policy.trip === null || finite(policy.trip)) ||
      !(policy.recover === null || finite(policy.recover)))
    errors.push("Threshold fields must have their declared types, even for non-threshold rules.");
  const c = policy.calibration;
  if (c !== null && (!record(c) ||
      c.deviceId !== policy.deviceId || !text(c.id) || !text(c.installationId) ||
      !text(c.approvedBy) || !finite(c.approvedAt) || c.approvedAt > now ||
      !finite(c.expiresAt) || c.expiresAt <= now ||
      !finite(c.scale) || c.scale === 0 || !finite(c.offset) ||
      !finite(c.inputMin) || !finite(c.inputMax) || c.inputMin >= c.inputMax ||
      !finite(c.uncertaintyMetres) || c.uncertaintyMetres < 0 ||
      !(c.inputField === "distance" || c.inputField === "water_depth") ||
      !(c.inputUnit === "cm" || c.inputUnit === "m") || c.outputUnit !== "m"))
    errors.push("Calibration must be null or a current, device-specific approved calibration.");
  if (policy.kind === "threshold") {
    if (!finite(policy.trip) || !finite(policy.recover) ||
        !(policy.direction === "high" || policy.direction === "low")) {
      errors.push("Explicit threshold direction and boundaries are required.");
    } else if (policy.direction === "high" ? policy.recover >= policy.trip : policy.recover <= policy.trip) {
      errors.push("Recovery must provide a nonzero hysteresis band.");
    }
    if (policy.metric === "water-level" && c === null)
      errors.push("A current, device-specific approved calibration is required.");
  }
  return errors;
}

export function validatePolicy(input: unknown, now: number):
  { valid: true; policy: AlarmPolicy } | { valid: false; errors: string[] } {
  const errors = policyErrors(input, now);
  return errors.length ? { valid: false, errors } : { valid: true, policy: input as AlarmPolicy };
}
