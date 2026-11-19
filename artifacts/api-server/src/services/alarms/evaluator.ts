import { policyErrors } from "./policy-validation";
import { isOpen, ruleIdentity } from "./types";
import type { AlarmPolicy, Condition, Evaluation, Observation, RuleState, Transition } from "./types";

function conditionFor(policy: AlarmPolicy, observation: Observation): Condition {
  if (policy.kind !== "threshold") {
    const matches = policy.kind === "sensor-fault" ? observation.quality === "Fault"
      : policy.kind === "stale" ? ["Stale", "Missing"].includes(observation.quality)
        : observation.quality === "Missing";
    return matches ? "breach" : observation.quality === "Valid" ? "recovered" : "unknown";
  }
  if (observation.quality !== "Valid" || observation.value === null ||
      !Number.isFinite(observation.value)) return "unknown";
  const { value } = observation;
  // Calibration uncertainty must not provide false proof of a normal level.
  const uncertainty = policy.metric === "water-level" ? policy.calibration!.uncertaintyMetres : 0;
  if (policy.direction === "high") {
    return value + uncertainty >= policy.trip! ? "breach"
      : value + uncertainty <= policy.recover! ? "recovered" : "hold";
  }
  return value - uncertainty <= policy.trip! ? "breach"
    : value - uncertainty >= policy.recover! ? "recovered" : "hold";
}

/** Deterministic reducer. Caller must atomically persist state, transition and job completion. */
export function evaluateRule(
  policy: AlarmPolicy, previous: RuleState, observation: Observation, newIncidentId: string,
): Evaluation {
  if (previous.key !== ruleIdentity(policy)) throw new Error("Rule state scope mismatch.");
  if (!Number.isSafeInteger(observation.sequence) || observation.sequence < 0 ||
      !Number.isFinite(observation.at) || !observation.id)
    throw new Error("Invalid observation metadata.");
  if (observation.sequence <= previous.lastSequence ||
      (previous.lastObservedAt !== null && observation.at < previous.lastObservedAt))
    return { state: previous, transition: null, ignored: true };
  const state: RuleState = { ...previous, incident: previous.incident ? { ...previous.incident } : null,
    lastSequence: observation.sequence, lastObservedAt: observation.at, policyRevision: policy.revision };
  const gap = previous.lastObservedAt === null || observation.at - previous.lastObservedAt > policy.maxSampleGapMs;
  const changedPolicy = previous.policyRevision !== policy.revision;
  if (gap || changedPolicy) {
    state.breachSince = state.recoverySince = null;
    state.breachSamples = state.recoverySamples = 0;
  }
  state.condition = policyErrors(policy, observation.at).length ? "unknown" : conditionFor(policy, observation);
  let transition: Transition | null = null;
  if (state.condition === "breach") {
    state.recoverySince = null; state.recoverySamples = 0;
    state.breachSince ??= observation.at;
    state.breachSamples += 1;
    if (!isOpen(state.incident) && state.breachSamples >= policy.triggerSamples &&
        observation.at - state.breachSince >= policy.triggerDurationMs) {
      if (!newIncidentId) throw new Error("A unique incident identity is required.");
      state.incident = {
        id: newIncidentId, status: "Active", activatedAt: observation.at,
        acknowledgedAt: null, acknowledgedBy: null, closedAt: null,
        policyId: policy.id, policyRevision: policy.revision, version: 1,
      };
      transition = { incidentId: newIncidentId, from: null, to: "Active", at: observation.at,
        actorId: null, reason: "Approved rule trigger criteria met.", observationId: observation.id };
    }
  } else if (state.condition === "recovered") {
    state.breachSince = null; state.breachSamples = 0;
    state.recoverySince ??= observation.at;
    state.recoverySamples += 1;
    // A different policy cannot silently resolve an incident opened by the old one.
    if (isOpen(state.incident) && state.incident!.policyId === policy.id &&
        state.incident!.policyRevision === policy.revision &&
        state.recoverySamples >= policy.recoverySamples &&
        observation.at - state.recoverySince >= policy.recoveryDurationMs) {
      const incident = state.incident!;
      transition = { incidentId: incident.id, from: incident.status, to: "Resolved",
        at: observation.at, actorId: null, reason: "Approved recovery criteria met.",
        observationId: observation.id };
      incident.status = "Resolved"; incident.closedAt = observation.at; incident.version += 1;
    }
  } else {
    state.breachSince = state.recoverySince = null;
    state.breachSamples = state.recoverySamples = 0;
  }
  return { state, transition, ignored: false };
}
