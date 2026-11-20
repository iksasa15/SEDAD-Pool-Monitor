/**
 * Pure provisional row <-> DTO mapping. No queries, defaults, eligibility checks,
 * clock reads or actor verification. All semantic decoding uses Phase 1 codecs.
 * JSONB inputs must already be parsed objects; text JSON is not guessed/parsed.
 */
import {
  decodeDraftPolicy, decodeHistoricalPolicy, decodeIncident, decodeRuleState,
  decodeTransition, decodePostgresBigint, decodePostgresTimestamp,
} from "../../services/alarms/persistence-codecs";
import type {
  DecodeResult, RuleContext, StoredDraftPolicy, StoredApprovedPolicy,
  StoredIncident, StoredRuleState, StoredTransition,
} from "../../services/alarms/persistence-types";
import {
  POLICY_COLUMNS, INCIDENT_COLUMNS, STATE_COLUMNS, TRANSITION_COLUMNS,
} from "./postgres-types";
import type {
  PostgresPolicyRow, PostgresIncidentRow, PostgresRuleStateRow, PostgresTransitionRow,
} from "./postgres-types";

const MIN_TIME = -62135596800000;
type Row = Record<string, unknown>;
function invalid<T>(): DecodeResult<T> {
  return Object.freeze({ ok: false as const, issues: Object.freeze([
    Object.freeze({ path: "$", kind: "shape" as const,
      message: "Invalid or unavailable PostgreSQL alarm row." }),
  ]) });
}
/** Never expose arbitrary exceptions, input values or column contents. */
function attempt<T>(operation: () => DecodeResult<T>): DecodeResult<T> {
  try { return operation(); } catch { return invalid<T>(); }
}
function row(input: unknown, columns: readonly string[]): Row {
  if (input === null || typeof input !== "object" ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(input)))
    throw new Error("shape");
  const keys = Reflect.ownKeys(input);
  const descriptors = Object.getOwnPropertyDescriptors(input);
  if (keys.length !== columns.length ||
      keys.some(key => typeof key !== "string" || !columns.includes(key)) ||
      columns.some(key => !Object.hasOwn(descriptors, key)) ||
      Object.values(descriptors).some(d => !("value" in d)))
    throw new Error("shape");
  return input as Row;
}
function take<T>(result: DecodeResult<T>) {
  if (!result.ok) throw new Error("invalid");
  return result.value;
}
function integer(value: unknown, minimum = 0): number {
  return take(decodePostgresBigint(value, minimum));
}
/** These columns are BIGINT milliseconds, NOT timestamptz or date strings. */
function time(value: unknown): number {
  return take(decodePostgresTimestamp(integer(value, MIN_TIME)));
}
function nullableTime(value: unknown): number | null {
  return value === null ? null : time(value);
}
function nullablePair(a: unknown, b: unknown): void {
  if ((a === null) !== (b === null)) throw new Error("partial");
}
function context(r: Row) {
  return { environment: r.environment, poolScope: r.pool_scope,
    deviceId: r.device_id, ruleKey: r.rule_key };
}
function envelope(r: Row) {
  // A SMALLINT schema_version is deliberately not coerced from text.
  return { schemaVersion: r.schema_version, context: context(r) };
}
/**
 * PostgreSQL UTF8 JSON/text cannot represent NUL or unpaired UTF-16 surrogates.
 * Reject instead of silently replacing characters. This is representability,
 * not a new safety threshold or configurable resource limit.
 */
function unicode(value: unknown): void {
  if (typeof value === "string") {
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      if (code === 0 || (code >= 0xdc00 && code <= 0xdfff)) throw new Error("unicode");
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = value.charCodeAt(++i);
        if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error("unicode");
      }
    }
  } else if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) { unicode(key); unicode(child); }
  }
}
function checked<T>(result: DecodeResult<T>): DecodeResult<T> {
  if (result.ok) unicode(result.value);
  return result;
}
function parameter(value: number): string {
  // Called only AFTER successful full DTO decoding.
  return BigInt(value).toString();
}
function nullableParameter(value: number | null): string | null {
  return value === null ? null : parameter(value);
}
function encoded<T>(value: T): DecodeResult<T> {
  unicode(value);
  // Nested JSON/arrays originate from detached, deeply frozen codec outputs.
  return Object.freeze({ ok: true as const, value: Object.freeze(value) }) as DecodeResult<T>;
}
function columns(ctx: RuleContext) {
  return { schema_version: 1, environment: ctx.environment, pool_scope: ctx.poolScope,
    device_id: ctx.deviceId, rule_key: ctx.ruleKey };
}
function policyCandidate(r: Row) {
  const approvalFields = [r.approval_actor, r.approved_at_ms,
    r.approval_reference, r.approval_content_digest];
  if (r.approval_state === "Draft") {
    if (approvalFields.some(v => v !== null)) throw new Error("approval");
  } else if (r.approval_state !== "Approved" || approvalFields.some(v => v === null)) {
    throw new Error("approval");
  }
  return { ...envelope(r), policyId: r.policy_id, revision: integer(r.revision, 1),
    rowVersion: integer(r.row_version, 1), createdAt: time(r.created_at_ms),
    createdActor: r.created_actor, approvalState: r.approval_state,
    config: r.configuration, calibrationSnapshot: r.calibration_snapshot,
    approval: r.approval_state === "Draft" ? null : {
      actor: r.approval_actor, approvedAt: time(r.approved_at_ms),
      reference: r.approval_reference, contentDigest: r.approval_content_digest,
    } };
}
/** Draft decoding never runs historical/current-eligibility validation. */
export function decodeDraftPolicyRow(input: unknown, expected: RuleContext): DecodeResult<StoredDraftPolicy> {
  return attempt(() => checked(decodeDraftPolicy(policyCandidate(row(input, POLICY_COLUMNS)), expected)));
}
/** Historical approval is NOT current eligibility or permission to approve. */
export function decodeHistoricalPolicyRow(input: unknown, expected: RuleContext): DecodeResult<StoredApprovedPolicy> {
  return attempt(() => checked(decodeHistoricalPolicy(policyCandidate(row(input, POLICY_COLUMNS)), expected)));
}
export function encodePolicyRow(input: unknown, expected: RuleContext): DecodeResult<PostgresPolicyRow> {
  return attempt(() => {
    // Inspect data descriptors, never invoke an input getter to select a decoder.
    if (input === null || typeof input !== "object") return invalid();
    const state = Object.getOwnPropertyDescriptor(input, "approvalState");
    if (!state || !("value" in state)) return invalid();
    let p;
    if (state.value === "Draft") p = take(checked(decodeDraftPolicy(input, expected)));
    else if (state.value === "Approved") p = take(checked(decodeHistoricalPolicy(input, expected)));
    else return invalid();
    return encoded<PostgresPolicyRow>({ ...columns(p.context), policy_id: p.policyId,
      revision: parameter(p.revision), row_version: parameter(p.rowVersion),
      created_at_ms: parameter(p.createdAt), created_actor: p.createdActor,
      approval_state: p.approvalState, configuration: p.config,
      calibration_snapshot: p.calibrationSnapshot, approval_actor: p.approval?.actor ?? null,
      approved_at_ms: p.approval === null ? null : parameter(p.approval.approvedAt),
      approval_reference: p.approval?.reference ?? null,
      approval_content_digest: p.approval?.contentDigest ?? null });
  });
}
export function decodeIncidentRow(input: unknown, expected: RuleContext): DecodeResult<StoredIncident> {
  return attempt(() => {
    const r = row(input, INCIDENT_COLUMNS);
    return checked(decodeIncident({ ...envelope(r), incident: {
      id: r.incident_id, status: r.status, activatedAt: time(r.activated_at_ms),
      acknowledgedAt: nullableTime(r.acknowledged_at_ms), acknowledgedBy: r.acknowledged_by,
      closedAt: nullableTime(r.closed_at_ms), policyId: r.policy_id,
      policyRevision: integer(r.policy_revision, 1), version: integer(r.incident_version, 1),
      lastEventAt: time(r.last_event_at_ms),
    }, acknowledgedActor: r.acknowledged_actor, createdAt: time(r.created_at_ms),
    updatedAt: time(r.updated_at_ms) }, expected));
  });
}
export function encodeIncidentRow(input: unknown, expected: RuleContext): DecodeResult<PostgresIncidentRow> {
  return attempt(() => {
    const p = take(checked(decodeIncident(input, expected))), i = p.incident;
    return encoded<PostgresIncidentRow>({ ...columns(p.context), incident_id: i.id,
      status: i.status, activated_at_ms: parameter(i.activatedAt),
      acknowledged_at_ms: nullableParameter(i.acknowledgedAt), acknowledged_by: i.acknowledgedBy,
      acknowledged_actor: p.acknowledgedActor, closed_at_ms: nullableParameter(i.closedAt),
      policy_id: i.policyId, policy_revision: parameter(i.policyRevision),
      incident_version: parameter(i.version), last_event_at_ms: parameter(i.lastEventAt),
      created_at_ms: parameter(p.createdAt), updated_at_ms: parameter(p.updatedAt) });
  });
}
/**
 * joinedIncident is an explicit, separately projected row or SQL absence (null).
 * No default argument: missing/corrupt joins must never produce fresh state.
 * A future caller must obtain both rows from one scoped consistent read.
 */
export function decodeRuleStateRow(
  input: unknown, joinedIncident: unknown, expected: RuleContext,
): DecodeResult<StoredRuleState> {
  return attempt(() => {
    const r = row(input, STATE_COLUMNS);
    const latest = joinedIncident === null ? null : take(decodeIncidentRow(joinedIncident, expected));
    return checked(decodeRuleState({ ...envelope(r), rowVersion: integer(r.row_version),
      updatedAt: time(r.updated_at_ms), state: {
        key: JSON.stringify([r.pool_scope, r.device_id, r.rule_key]),
        policyId: r.policy_id, policyRevision: integer(r.policy_revision, 1),
        retiredPolicyIds: r.retired_policy_ids, lastSequence: integer(r.last_sequence, -1),
        lastObservedAt: nullableTime(r.last_observed_at_ms), breachSince: nullableTime(r.breach_since_ms),
        breachSamples: integer(r.breach_samples), recoverySince: nullableTime(r.recovery_since_ms),
        recoverySamples: integer(r.recovery_samples), condition: r.condition,
      }, latestIncidentId: r.latest_incident_id, latestIncident: latest }, expected));
  });
}
export function encodeRuleStateRow(input: unknown, expected: RuleContext): DecodeResult<PostgresRuleStateRow> {
  return attempt(() => {
    const p = take(checked(decodeRuleState(input, expected))), s = p.state;
    return encoded<PostgresRuleStateRow>({ ...columns(p.context), row_version: parameter(p.rowVersion),
      updated_at_ms: parameter(p.updatedAt), policy_id: s.policyId,
      policy_revision: parameter(s.policyRevision), retired_policy_ids: s.retiredPolicyIds,
      last_sequence: parameter(s.lastSequence), last_observed_at_ms: nullableParameter(s.lastObservedAt),
      breach_since_ms: nullableParameter(s.breachSince), breach_samples: parameter(s.breachSamples),
      recovery_since_ms: nullableParameter(s.recoverySince), recovery_samples: parameter(s.recoverySamples),
      condition: s.condition, latest_incident_id: p.latestIncidentId });
  });
}
export function decodeTransitionRow(input: unknown, expected: RuleContext): DecodeResult<StoredTransition> {
  return attempt(() => {
    const r = row(input, TRANSITION_COLUMNS);
    nullablePair(r.idempotency_key, r.request_fingerprint);
    return checked(decodeTransition({ ...envelope(r), id: r.transition_id,
      resultingVersion: integer(r.resulting_version, 1), transition: {
        incidentId: r.incident_id, from: r.from_status, to: r.to_status,
        at: time(r.event_at_ms), actorId: r.actor_id, reason: r.reason, observationId: r.observation_id,
      }, actor: r.actor_snapshot, recordedAt: time(r.recorded_at_ms),
      idempotency: r.idempotency_key === null ? null : {
        key: r.idempotency_key, requestFingerprint: r.request_fingerprint,
      } }, expected));
  });
}
export function encodeTransitionRow(input: unknown, expected: RuleContext): DecodeResult<PostgresTransitionRow> {
  return attempt(() => {
    const p = take(checked(decodeTransition(input, expected))), t = p.transition;
    return encoded<PostgresTransitionRow>({ ...columns(p.context), transition_id: p.id,
      incident_id: t.incidentId, resulting_version: parameter(p.resultingVersion),
      from_status: t.from, to_status: t.to, event_at_ms: parameter(t.at),
      actor_id: t.actorId, actor_snapshot: p.actor, reason: t.reason,
      observation_id: t.observationId, recorded_at_ms: parameter(p.recordedAt),
      idempotency_key: p.idempotency?.key ?? null,
      request_fingerprint: p.idempotency?.requestFingerprint ?? null });
  });
}
