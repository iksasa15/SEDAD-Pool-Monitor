import { validatePolicy } from "./policy-validation";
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
  input: unknown, previous: RuleState, observation: Observation, newIncidentId: string,
): Evaluation {
  const unavailable = (reason: NonNullable<Evaluation["unavailableReason"]>, errors?: string[]): Evaluation => ({
    state: { ...previous, condition: "unknown", breachSince: null, breachSamples: 0,
      recoverySince: null, recoverySamples: 0 },
    transition: null, ignored: true, unavailableReason: reason, ...(errors ? { errors } : {}),
  });
  const validation = validatePolicy(input, observation.at);
  if (!validation.valid) return unavailable("invalid-policy", validation.errors);
  const policy = validation.policy;
  if (previous.key !== ruleIdentity(policy)) throw new Error("Rule state scope mismatch.");
  // Do not infer missing identity/order metadata from an older serialized state.
  if (typeof previous.policyId !== "string" || !previous.policyId.trim() ||
      !Number.isSafeInteger(previous.policyRevision) || previous.policyRevision < 1 ||
      !Array.isArray(previous.retiredPolicyIds) ||
      !Array.from(previous.retiredPolicyIds).every(id => typeof id === "string" && id.trim()) ||
      (previous.incident && !Number.isFinite(previous.incident.lastEventAt)))
    return unavailable("state-unavailable");
  if (previous.retiredPolicyIds.includes(policy.id)) return unavailable("retired-policy");
  if (previous.policyId === policy.id && policy.revision < previous.policyRevision)
    return unavailable("policy-rollback");
  if (!Number.isSafeInteger(observation.sequence) || observation.sequence < 0 ||
      !Number.isFinite(observation.at) || !observation.id)
    throw new Error("Invalid observation metadata.");
  const incidentEventAt = previous.incident ? Math.max(previous.incident.lastEventAt,
    previous.incident.activatedAt, previous.incident.acknowledgedAt ?? -Infinity,
    previous.incident.closedAt ?? -Infinity) : -Infinity;
  if (observation.sequence <= previous.lastSequence ||
      (previous.lastObservedAt !== null && observation.at < previous.lastObservedAt) ||
      observation.at < incidentEventAt)
    return { state: previous, transition: null, ignored: true, unavailableReason: null };
  const state: RuleState = { ...previous, incident: previous.incident ? { ...previous.incident } : null,
    lastSequence: observation.sequence, lastObservedAt: observation.at,
    policyId: policy.id, policyRevision: policy.revision,
    retiredPolicyIds: previous.policyId === policy.id ? [...previous.retiredPolicyIds]
      : [...previous.retiredPolicyIds, previous.policyId] };
  const gap = previous.lastObservedAt === null || observation.at - previous.lastObservedAt > policy.maxSampleGapMs;
  const changedPolicy = previous.policyId !== policy.id || previous.policyRevision !== policy.revision;
  if (gap || changedPolicy) {
    state.breachSince = state.recoverySince = null;
    state.breachSamples = state.recoverySamples = 0;
  }
  // Acknowledgment starts a new recovery evidence window, not proof of recovery.
  if (state.incident?.acknowledgedAt !== null && state.incident?.acknowledgedAt !== undefined &&
      state.recoverySince !== null && state.recoverySince < state.incident.acknowledgedAt) {
    state.recoverySince = null; state.recoverySamples = 0;
  }
  if (state.incident) state.incident.lastEventAt = observation.at;
  state.condition = conditionFor(policy, observation);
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
        policyId: policy.id, policyRevision: policy.revision, version: 1, lastEventAt: observation.at,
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
  return { state, transition, ignored: false, unavailableReason: null };
}
