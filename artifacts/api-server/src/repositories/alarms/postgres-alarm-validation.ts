/** Storage-only cross-record validation. No evaluator, I/O or authorization. */
import { isDeepStrictEqual } from "node:util";
import {
  ALARM_POOL_SCOPE, AlarmPersistenceError, AlarmVersionConflict,
} from "../../services/alarms/persistence-types";
import type {
  RuleContext, ExpectedVersions, StoredRuleState, StoredIncident, StoredTransition,
  DeepReadonly,
} from "../../services/alarms/persistence-types";
import type { AtomicRuleWrite } from "../alarm-repository";
import {
  encodeRuleStateRow, decodeRuleStateRow, encodeIncidentRow, decodeIncidentRow,
  encodeTransitionRow, decodeTransitionRow,
} from "./postgres-row-mappers";

export const same = isDeepStrictEqual;
export function invalid(): never { throw new AlarmPersistenceError("INVALID_STORAGE_DATA"); }
export function conflict(expected: ExpectedVersions): never { throw new AlarmVersionConflict(expected); }
export function text(value: unknown): asserts value is string {
  if (typeof value !== "string" || !value || value.trim() !== value ||
      /[\u0000-\u001f]/.test(value)) invalid();
  // PostgreSQL UTF8 must not silently replace unpaired surrogates.
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c >= 0xdc00 && c <= 0xdfff) invalid();
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) invalid();
    }
  }
}
export function integer(value: unknown, min = 0): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) invalid();
}
export function scope(input: RuleContext): RuleContext {
  if (!input || Object.getPrototypeOf(input) !== Object.prototype ||
      Reflect.ownKeys(input).length !== 4 ||
      Object.values(Object.getOwnPropertyDescriptors(input)).some(d => !("value" in d))) invalid();
  if (!["development", "production"].includes(input.environment) ||
      input.poolScope !== ALARM_POOL_SCOPE) invalid();
  text(input.deviceId); text(input.ruleKey);
  return Object.freeze({ environment: input.environment, poolScope: input.poolScope,
    deviceId: input.deviceId, ruleKey: input.ruleKey });
}
export function expectations(input: ExpectedVersions): ExpectedVersions {
  if (!input || !input.state) invalid();
  if (input.state.kind === "existing") integer(input.state.rowVersion);
  else if (input.state.kind !== "new") invalid();
  if (input.incidentVersion !== null) integer(input.incidentVersion, 1);
  if (input.state.kind === "new" && input.incidentVersion !== null) invalid();
  return Object.freeze({
    state: Object.freeze(input.state.kind === "new" ? { kind: "new" as const } :
      { kind: "existing" as const, rowVersion: input.state.rowVersion }),
    incidentVersion: input.incidentVersion,
  });
}
export function checkExpected(
  prior: DeepReadonly<StoredRuleState> | null, expected: ExpectedVersions,
): void {
  if (expected.state.kind === "new" ? prior !== null :
      prior === null || prior.rowVersion !== expected.state.rowVersion) conflict(expected);
  if ((prior?.latestIncident?.incident.version ?? null) !== expected.incidentVersion) conflict(expected);
}
export function decoded<T>(result: { ok: true; value: T } | { ok: false }): T {
  if (!result.ok) invalid();
  return result.value;
}
export function normalizeWrite(change: AtomicRuleWrite, ctx: RuleContext): AtomicRuleWrite {
  if (!change) invalid();
  const srow = decoded(encodeRuleStateRow(change.state, ctx));
  const joined = change.state.latestIncident === null ? null :
    decoded(encodeIncidentRow(change.state.latestIncident, ctx));
  const state = decoded(decodeRuleStateRow(srow, joined, ctx));
  if (change.kind === "state-only") {
    if (change.incident !== null || change.transition !== null) invalid();
    return { kind: change.kind, state, incident: null, transition: null };
  }
  if (!["incident-update", "incident-transition"].includes(change.kind)) invalid();
  const incident = decoded(decodeIncidentRow(decoded(encodeIncidentRow(change.incident, ctx)), ctx));
  if (!same(state.latestIncident, incident) || state.latestIncidentId !== incident.incident.id) invalid();
  if (change.kind === "incident-update") {
    if (change.transition !== null) invalid();
    return { kind: change.kind, state, incident, transition: null };
  }
  const transition = decoded(decodeTransitionRow(decoded(encodeTransitionRow(change.transition, ctx)), ctx));
  return { kind: change.kind, state, incident, transition };
}
export function validateWrite(
  prior: DeepReadonly<StoredRuleState> | null, change: AtomicRuleWrite,
): void {
  const next = change.state, s = next.state, old = prior?.state;
  if (next.rowVersion !== (prior ? prior.rowVersion + 1 : 0)) invalid();
  if (prior) {
    if (next.updatedAt < prior.updatedAt || s.lastSequence < prior.state.lastSequence ||
        (prior.state.lastObservedAt !== null &&
          (s.lastObservedAt === null || s.lastObservedAt < prior.state.lastObservedAt))) invalid();
    if (s.lastSequence === old!.lastSequence && s.lastObservedAt !== old!.lastObservedAt) invalid();
    const cleared = s.condition === "unknown" && s.breachSince === null && s.breachSamples === 0 &&
      s.recoverySince === null && s.recoverySamples === 0;
    if (s.policyId !== old!.policyId || s.policyRevision !== old!.policyRevision) {
      // A new identity starts with no evidence. Its first observation may add
      // exactly one sample, never inherit a prior policy's counters or windows.
      if (s.lastSequence === old!.lastSequence) {
        if (!cleared) invalid();
      } else if (s.lastObservedAt === null ||
          s.breachSamples !== (s.condition === "breach" ? 1 : 0) ||
          s.recoverySamples !== (s.condition === "recovered" ? 1 : 0) ||
          s.breachSince !== (s.condition === "breach" ? s.lastObservedAt : null) ||
          s.recoverySince !== (s.condition === "recovered" ? s.lastObservedAt : null)) invalid();
    }
    if (s.lastSequence === old!.lastSequence && !cleared && s.policyId === old!.policyId &&
        s.policyRevision === old!.policyRevision && !same(
          [s.breachSince, s.breachSamples, s.recoverySince, s.recoverySamples, s.condition],
          [old!.breachSince, old!.breachSamples, old!.recoverySince, old!.recoverySamples, old!.condition]))
      invalid(); // No invented samples. A conservative Unknown reset discards evidence only.
    if (s.policyId === old!.policyId) {
      if (s.policyRevision < old!.policyRevision || !same(s.retiredPolicyIds, old!.retiredPolicyIds)) invalid();
    } else if (old!.retiredPolicyIds.includes(s.policyId) ||
        !same(s.retiredPolicyIds, [...old!.retiredPolicyIds, old!.policyId])) invalid();
  } else if (s.retiredPolicyIds.length !== 0) invalid();

  const previous = prior?.latestIncident ?? null;
  if (change.kind === "state-only") {
    if (!same(next.latestIncident, previous) ||
        next.latestIncidentId !== (previous?.incident.id ?? null)) invalid();
    if (!prior && (s.lastSequence !== -1 || s.lastObservedAt !== null ||
        s.condition !== "unknown")) invalid();
    return;
  }
  const candidate = change.incident, i = candidate.incident;
  if (candidate.updatedAt > next.updatedAt) invalid();
  if (previous && (candidate.updatedAt < previous.updatedAt ||
      i.lastEventAt < previous.incident.lastEventAt)) invalid();
  if (change.kind === "incident-update") {
    if (!previous || !same(
      { ...candidate, updatedAt: previous.updatedAt,
        incident: { ...i, lastEventAt: previous.incident.lastEventAt } }, previous)) invalid();
    const observed = old !== undefined && s.lastSequence > old.lastSequence;
    if ((i.lastEventAt > previous.incident.lastEventAt || observed) &&
        (!observed || s.lastObservedAt !== i.lastEventAt)) invalid();
    return;
  }
  const record = change.transition, t = record.transition;
  if (t.incidentId !== i.id || t.to !== i.status || t.at !== i.lastEventAt ||
      record.resultingVersion !== i.version || record.recordedAt > candidate.updatedAt) invalid();
  if (record.actor === null && (s.lastObservedAt !== t.at ||
      s.lastSequence <= (old?.lastSequence ?? -1) ||
      s.condition !== (t.to === "Active" ? "breach" : "recovered"))) invalid();
  if (previous && record.recordedAt < previous.updatedAt) invalid();
  if (t.from === null) {
    if (previous && (["Active", "Acknowledged"].includes(previous.incident.status) ||
        previous.incident.id === i.id)) invalid();
    if (i.activatedAt !== t.at || i.policyId !== s.policyId ||
        i.policyRevision !== s.policyRevision) invalid();
  } else {
    if (!previous || previous.incident.id !== i.id ||
        previous.incident.status !== t.from || i.version !== previous.incident.version + 1 ||
        candidate.createdAt !== previous.createdAt ||
        i.activatedAt !== previous.incident.activatedAt ||
        i.policyId !== previous.incident.policyId ||
        i.policyRevision !== previous.incident.policyRevision) invalid();
    if (t.to === "Acknowledged") {
      if (i.acknowledgedAt !== t.at || !same(candidate.acknowledgedActor, record.actor) ||
          i.acknowledgedBy !== t.actorId) invalid();
    } else {
      if (i.closedAt !== t.at || i.acknowledgedAt !== previous.incident.acknowledgedAt ||
          i.acknowledgedBy !== previous.incident.acknowledgedBy ||
          !same(candidate.acknowledgedActor, previous.acknowledgedActor)) invalid();
      // A replacement/revision must not silently recover another policy's incident.
      if (t.to === "Resolved" && (i.policyId !== s.policyId || i.policyRevision !== s.policyRevision)) invalid();
    }
    // User actions cannot masquerade as new observations.
    if (record.actor !== null && (!old || s.lastSequence !== old.lastSequence ||
        s.lastObservedAt !== old.lastObservedAt)) invalid();
  }
}
/** Full history is checked, not just the existence of a latest version number. */
export function validateHistory(
  incident: DeepReadonly<StoredIncident>, history: readonly DeepReadonly<StoredTransition>[],
): void {
  const i = incident.incident;
  if (history.length !== i.version) invalid();
  let status: string | null = null, last = i.activatedAt;
  for (let n = 0; n < history.length; n++) {
    const h = history[n], t = h.transition;
    if (t.incidentId !== i.id || h.resultingVersion !== n + 1 || t.from !== status ||
        t.at < last || t.at > i.lastEventAt || h.recordedAt > incident.updatedAt) invalid();
    if (n === 0 && t.at !== i.activatedAt) invalid();
    if (t.to === "Acknowledged" && (t.at !== i.acknowledgedAt ||
        t.actorId !== i.acknowledgedBy || !same(h.actor, incident.acknowledgedActor))) invalid();
    if (["Resolved", "False alarm"].includes(t.to) && t.at !== i.closedAt) invalid();
    status = t.to; last = t.at;
  }
  if (status !== i.status) invalid();
}
