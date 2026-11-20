/** Entirely synthetic values. No approved limits, real identities or DB client. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  decodeDraftPolicyRow, decodeHistoricalPolicyRow, encodePolicyRow,
  decodeIncidentRow, encodeIncidentRow, decodeRuleStateRow, encodeRuleStateRow,
  decodeTransitionRow, encodeTransitionRow,
} from "../src/repositories/alarms/postgres-row-mappers.ts";
import { denyApproval } from "../src/services/alarms/persistence-types.ts";
import { disabledMonitoringStatus } from "../src/services/alarms/foundation.ts";

const ctx = Object.freeze({ environment: "development", poolScope: "sedad-existing-pool",
  deviceId: "synthetic-device", ruleKey: "synthetic-rule" });
const actor = Object.freeze({ environment: "development", issuer: "https://synthetic.invalid",
  subject: "synthetic-subject", internalUserId: "synthetic-user" });
const approvalActor = { ...actor, roleAtApproval: "synthetic-role-no-capability" };
const hash = "a".repeat(64);
const clone = value => structuredClone(value);
const envelope = () => ({ schema_version: 1, environment: ctx.environment,
  pool_scope: ctx.poolScope, device_id: ctx.deviceId, rule_key: ctx.ruleKey });
function policyRow() {
  return { ...envelope(), policy_id: "synthetic-policy", revision: "1", row_version: "1",
    created_at_ms: "0", created_actor: clone(actor), approval_state: "Draft",
    configuration: {}, calibration_snapshot: null, approval_actor: null,
    approved_at_ms: null, approval_reference: null, approval_content_digest: null };
}
function approvedRow() {
  return { ...policyRow(), approval_state: "Approved", configuration: {
    metric: "temperature", kind: "threshold", severity: "Warning", unit: "°C",
    direction: "high", trip: 100, recover: 90, triggerDurationMs: 10, triggerSamples: 2,
    recoveryDurationMs: 10, recoverySamples: 2, maxSampleGapMs: 20,
    validDiagnostics: ["synthetic-valid"], faultDiagnostics: ["synthetic-fault"],
    calibrationProposal: null,
  }, approval_actor: clone(approvalActor), approved_at_ms: "10",
  approval_reference: "synthetic-review", approval_content_digest: hash };
}
function incidentRow() {
  return { ...envelope(), incident_id: "synthetic-incident", status: "Active",
    activated_at_ms: "10", acknowledged_at_ms: null, acknowledged_by: null,
    acknowledged_actor: null, closed_at_ms: null, policy_id: "synthetic-policy",
    policy_revision: "1", incident_version: "1", last_event_at_ms: "20",
    created_at_ms: "10", updated_at_ms: "30" };
}
function stateRow() {
  return { ...envelope(), row_version: "0", updated_at_ms: "0",
    policy_id: "synthetic-policy", policy_revision: "1", retired_policy_ids: [],
    last_sequence: "-1", last_observed_at_ms: null, breach_since_ms: null,
    breach_samples: "0", recovery_since_ms: null, recovery_samples: "0",
    condition: "unknown", latest_incident_id: null };
}
function observedStateRow() {
  return { ...stateRow(), row_version: "2", updated_at_ms: "30",
    last_sequence: "1", last_observed_at_ms: "20",
    breach_since_ms: "10", breach_samples: "1", condition: "breach",
    latest_incident_id: "synthetic-incident" };
}
function transitionRow() {
  return { ...envelope(), transition_id: "synthetic-transition",
    incident_id: "synthetic-incident", resulting_version: "2", from_status: "Active",
    to_status: "Acknowledged", event_at_ms: "20", actor_id: actor.internalUserId,
    actor_snapshot: clone(actor), reason: "Synthetic action", observation_id: null,
    recorded_at_ms: "30", idempotency_key: "synthetic-key", request_fingerprint: hash };
}
function good(result) {
  assert.equal(result.ok, true, result.ok ? undefined : JSON.stringify(result.issues));
  return result.value;
}
function bad(result) {
  assert.equal(result.ok, false);
  assert.equal("value" in result, false);
  assert.ok(result.issues.length);
  assert.ok(Object.isFrozen(result.issues));
}
const readers = [
  [policyRow, (r, c = ctx) => decodeDraftPolicyRow(r, c)],
  [approvedRow, (r, c = ctx) => decodeHistoricalPolicyRow(r, c)],
  [incidentRow, (r, c = ctx) => decodeIncidentRow(r, c)],
  [stateRow, (r, c = ctx) => decodeRuleStateRow(r, null, c)],
  [transitionRow, (r, c = ctx) => decodeTransitionRow(r, c)],
];

test("partial Draft JSON remains partial and is not historical approval", () => {
  for (const config of [{}, { metric: "tds" }, { calibrationProposal: { inputField: "distance" } }]) {
    const r = { ...policyRow(), configuration: config };
    const p = good(decodeDraftPolicyRow(r, ctx));
    assert.deepEqual(p.config, config);
    assert.equal(Object.hasOwn(p.config, "trip"), false);
    assert.equal(p.approval, null);
    assert.deepEqual(good(encodePolicyRow(p, ctx)), r);
    bad(decodeHistoricalPolicyRow(r, ctx));
  }
  bad(decodeDraftPolicyRow(approvedRow(), ctx));
});

test("historical policy mapping preserves all fields without current eligibility", () => {
  const r = approvedRow(), p = good(decodeHistoricalPolicyRow(r, ctx));
  assert.deepEqual(good(encodePolicyRow(p, ctx)), r);
  assert.equal(p.approval.actor.roleAtApproval, approvalActor.roleAtApproval);
  assert.equal(p.approval.contentDigest, hash);
  assert.equal(Object.hasOwn(p.approval.actor, "role"), false);
});

test("expired calibration remains decodable history with unchanged original units", () => {
  const r = approvedRow();
  const proposal = { id: "synthetic-calibration", deviceId: ctx.deviceId,
    installationId: "synthetic-installation", inputField: "distance",
    inputUnit: "cm", outputUnit: "m", scale: -0.01, offset: 2,
    inputMin: 0, inputMax: 200, uncertaintyMetres: 0.1, expiresAt: 100 };
  r.configuration = { ...r.configuration, metric: "water-level", unit: "m",
    trip: 1.5, recover: 1.2, calibrationProposal: proposal };
  r.calibration_snapshot = { ...proposal, schemaVersion: 1, approvedBy: actor.internalUserId,
    approvedAt: 10, approvalActor: clone(approvalActor), approvalReference: "synthetic-review" };
  // No now() or freshness/eligibility decision exists in these mappers.
  assert.deepEqual(good(encodePolicyRow(good(decodeHistoricalPolicyRow(r, ctx)), ctx)), r);
});

test("incident rows round-trip exactly; numeric SQL columns are not confused with DTOs", () => {
  const r = incidentRow(), p = good(decodeIncidentRow(r, ctx));
  assert.deepEqual(p.incident, { id: "synthetic-incident", status: "Active",
    activatedAt: 10, acknowledgedAt: null, acknowledgedBy: null, closedAt: null,
    policyId: "synthetic-policy", policyRevision: 1, version: 1, lastEventAt: 20 });
  assert.equal(p.createdAt, 10);
  assert.equal(p.updatedAt, 30);
  assert.deepEqual(good(encodeIncidentRow(p, ctx)), r);
});

test("genuine empty observation history preserves zero version and minus-one sequence", () => {
  const r = stateRow(), p = good(decodeRuleStateRow(r, null, ctx));
  assert.equal(p.rowVersion, 0);
  assert.equal(p.state.lastSequence, -1);
  assert.equal(p.state.lastObservedAt, null);
  assert.equal(p.latestIncident, null);
  assert.equal(p.state.key, JSON.stringify([ctx.poolScope, ctx.deviceId, ctx.ruleKey]));
  assert.deepEqual(good(encodeRuleStateRow(p, ctx)), r);
});

test("same-context hydration preserves retired ID order and incident snapshot", () => {
  const r = observedStateRow();
  r.retired_policy_ids = ["synthetic-retired-b", "synthetic-retired-a"];
  const p = good(decodeRuleStateRow(r, incidentRow(), ctx));
  assert.deepEqual(p.state.retiredPolicyIds, r.retired_policy_ids);
  assert.equal(p.latestIncident.incident.id, r.latest_incident_id);
  assert.deepEqual(good(encodeRuleStateRow(p, ctx)), r);
});

test("missing, extra, cross-context and mismatched incident joins fail, never bootstrap", () => {
  for (const join of [null, undefined, {}, { ...incidentRow(), incident_id: "other" },
    { ...incidentRow(), environment: "production" }, { ...incidentRow(), device_id: "other" }])
    bad(decodeRuleStateRow(observedStateRow(), join, ctx));
  bad(decodeRuleStateRow(stateRow(), incidentRow(), ctx));
  bad(decodeRuleStateRow(null, null, ctx));
});

test("acknowledgment newer than the last observation is retained, not clamped", () => {
  const r = observedStateRow(), i = incidentRow();
  Object.assign(i, { status: "Acknowledged", acknowledged_at_ms: "25",
    acknowledged_by: actor.internalUserId, acknowledged_actor: clone(actor),
    incident_version: "2", last_event_at_ms: "25" });
  const p = good(decodeRuleStateRow(r, i, ctx));
  assert.equal(p.state.lastObservedAt, 20);
  assert.equal(p.latestIncident.incident.acknowledgedAt, 25);
  bad(decodeRuleStateRow(r, { ...i, last_event_at_ms: "19" }, ctx));
});

test("transition mapping preserves actor snapshot, optional key and exact field names", () => {
  const r = transitionRow(), p = good(decodeTransitionRow(r, ctx));
  assert.equal(p.id, r.transition_id);
  assert.equal(p.transition.at, 20);
  assert.equal(p.recordedAt, 30);
  assert.deepEqual(p.idempotency, { key: "synthetic-key", requestFingerprint: hash });
  assert.deepEqual(good(encodeTransitionRow(p, ctx)), r);
  const withoutKey = { ...r, idempotency_key: null, request_fingerprint: null };
  assert.equal(good(decodeTransitionRow(withoutKey, ctx)).idempotency, null);
});

test("system activation preserves observation identity without a human actor", () => {
  const r = { ...transitionRow(), from_status: null, to_status: "Active",
    resulting_version: "1", actor_id: null, actor_snapshot: null,
    observation_id: "synthetic-observation", idempotency_key: null, request_fingerprint: null };
  assert.deepEqual(good(encodeTransitionRow(good(decodeTransitionRow(r, ctx)), ctx)), r);
  bad(decodeTransitionRow({ ...r, actor_snapshot: clone(actor) }, ctx));
});

test("all scoped envelopes reject mismatched expected and stored identities", () => {
  for (const [fixture, read] of readers) {
    for (const [field, column, value] of [
      ["environment", "environment", "production"], ["poolScope", "pool_scope", "other"],
      ["deviceId", "device_id", "other"], ["ruleKey", "rule_key", "other"],
    ]) {
      bad(read(fixture(), { ...ctx, [field]: value }));
      bad(read({ ...fixture(), [column]: value }));
    }
    bad(read(fixture(), null));
  }
});

test("every missing projected column and every extra column is rejected", () => {
  for (const [fixture, read] of readers) {
    for (const key of Object.keys(fixture())) {
      const r = fixture(); delete r[key]; bad(read(r));
    }
    bad(read({ ...fixture(), synthetic_extra: "not a column" }));
    bad(read({ ...fixture(), [Symbol("extra")]: true }));
    bad(read({ ...fixture(), schema_version: "1" }));
  }
});

test("getters, non-plain rows and malformed shapes never execute accessors or throw", () => {
  let invoked = 0;
  for (const [fixture, read] of readers) {
    const r = fixture(), key = Object.keys(r)[0];
    Object.defineProperty(r, key, { enumerable: true, get() { invoked++; throw new Error("synthetic"); } });
    for (const value of [r, null, undefined, [], new Date(0), "row"])
      assert.doesNotThrow(() => bad(read(value)));
  }
  const input = {};
  Object.defineProperty(input, "approvalState", { get() { invoked++; } });
  bad(encodePolicyRow(input, ctx));
  assert.equal(invoked, 0);
});

test("BIGINT representations stay exact and reject unsafe or noncanonical input", () => {
  for (const value of ["9007199254740991", 9007199254740991n, 9007199254740991]) {
    const p = good(decodeDraftPolicyRow({ ...policyRow(), revision: value }, ctx));
    assert.equal(good(encodePolicyRow(p, ctx)).revision, "9007199254740991");
  }
  for (const value of ["9007199254740992", 9007199254740992n, 9007199254740992,
    "01", "+1", "-0", "1.0", "1e0", "", NaN, Infinity, 1.5, null, undefined, -1])
    bad(decodeDraftPolicyRow({ ...policyRow(), revision: value }, ctx));
  bad(decodeRuleStateRow({ ...stateRow(), last_sequence: "-2" }, null, ctx));
  bad(decodeRuleStateRow({ ...stateRow(), row_version: "-1" }, null, ctx));
});

test("millisecond timestamps round-trip UTC limits without Date parser coercion", () => {
  for (const ms of [-62135596800000, -1, 0, 253402300799999]) {
    const r = { ...policyRow(), created_at_ms: String(ms) };
    const p = good(decodeDraftPolicyRow(r, ctx));
    assert.equal(p.createdAt, ms);
    assert.equal(good(encodePolicyRow(p, ctx)).created_at_ms, String(ms));
    for (const input of [ms, new Date(ms), new Date(ms).toISOString()]) {
      assert.equal(good(encodePolicyRow({ ...p, createdAt: input }, ctx)).created_at_ms, String(ms));
    }
  }
  for (const value of ["-62135596800001", "253402300800000", "0.0001",
    new Date(0), "1970-01-01T00:00:00.000Z"])
    bad(decodeDraftPolicyRow({ ...policyRow(), created_at_ms: value }, ctx));
  const p = good(decodeDraftPolicyRow(policyRow(), ctx));
  bad(encodePolicyRow({ ...p, createdAt: "1970-01-01T00:00:00.000001Z" }, ctx));
  assert.equal(good(encodePolicyRow({ ...p, createdAt: "1970-01-01T03:00:00+03:00" }, ctx)).created_at_ms, "0");
});

test("partial approval and idempotency envelopes are not normalized to null", () => {
  for (const key of ["approval_actor", "approved_at_ms", "approval_reference", "approval_content_digest"]) {
    bad(decodeDraftPolicyRow({ ...policyRow(), [key]: approvedRow()[key] }, ctx));
    bad(decodeHistoricalPolicyRow({ ...approvedRow(), [key]: null }, ctx));
  }
  bad(decodeTransitionRow({ ...transitionRow(), idempotency_key: null }, ctx));
  bad(decodeTransitionRow({ ...transitionRow(), request_fingerprint: null }, ctx));
});

test("JSON text, JSON null and missing JSON are rejected without fallback objects", () => {
  for (const value of [null, undefined, "{}", "null", [], { password: "synthetic-not-a-secret" }])
    bad(decodeDraftPolicyRow({ ...policyRow(), configuration: value }, ctx));
  bad(decodeDraftPolicyRow({ ...policyRow(), calibration_snapshot: {} }, ctx));
  bad(decodeHistoricalPolicyRow({ ...approvedRow(), calibration_snapshot: {} }, ctx));
});

test("malformed counters, retired IDs and lineage are rejected without repair", () => {
  for (const patch of [
    { retired_policy_ids: ["duplicate", "duplicate"] },
    { retired_policy_ids: ["synthetic-policy"] }, { retired_policy_ids: [null] },
    { retired_policy_ids: "[]" }, { retired_policy_ids: new Array(1) },
    { breach_samples: "1" }, { last_sequence: "0" }, { last_observed_at_ms: "0" },
  ]) bad(decodeRuleStateRow({ ...stateRow(), ...patch }, null, ctx));
  bad(decodeRuleStateRow(observedStateRow(), { ...incidentRow(), policy_revision: "2" }, ctx));
  bad(decodeRuleStateRow(observedStateRow(), { ...incidentRow(), policy_id: "not-retired" }, ctx));
});

test("malformed lifecycle and provenance are rejected by actual Phase 1 codecs", () => {
  bad(decodeIncidentRow({ ...incidentRow(), status: "Resolved" }, ctx));
  bad(decodeIncidentRow({ ...incidentRow(), acknowledged_actor: clone(actor) }, ctx));
  bad(decodeTransitionRow({ ...transitionRow(), from_status: "Resolved" }, ctx));
  bad(decodeTransitionRow({ ...transitionRow(), actor_id: "different" }, ctx));
  bad(decodeHistoricalPolicyRow({ ...approvedRow(), approval_actor: { ...approvalActor, environment: "production" } }, ctx));
  bad(decodeHistoricalPolicyRow({ ...approvedRow(), approval_actor: { ...approvalActor, role: "Owner" } }, ctx));
});

test("PostgreSQL-unrepresentable Unicode fails without lossy replacement", () => {
  for (const value of ["synthetic\u0000id", "synthetic\ud800id", "synthetic\udfffid"]) {
    bad(decodeDraftPolicyRow({ ...policyRow(), policy_id: value }, ctx));
    const p = good(decodeDraftPolicyRow(policyRow(), ctx));
    bad(encodePolicyRow({ ...p, policyId: value }, ctx));
    const r = approvedRow(); r.configuration.validDiagnostics = [value];
    bad(decodeHistoricalPolicyRow(r, ctx));
  }
  const r = policyRow(); r.policy_id = "synthetic-\ud83d\ude00";
  assert.equal(good(encodePolicyRow(good(decodeDraftPolicyRow(r, ctx)), ctx)).policy_id, r.policy_id);
});

test("decoded and encoded snapshots are detached and deeply frozen", () => {
  const r = approvedRow(), p = good(decodeHistoricalPolicyRow(r, ctx));
  r.configuration.validDiagnostics.push("later");
  assert.deepEqual(p.config.validDiagnostics, ["synthetic-valid"]);
  const encoded = good(encodePolicyRow(p, ctx));
  assert.ok(Object.isFrozen(encoded));
  assert.ok(Object.isFrozen(encoded.configuration));
  assert.throws(() => encoded.configuration.validDiagnostics.push("later"), TypeError);
});

test("write-side validation rejects contradictory DTOs before producing parameters", () => {
  for (const [read, write, fixture] of [
    [decodeDraftPolicyRow, encodePolicyRow, policyRow],
    [decodeIncidentRow, encodeIncidentRow, incidentRow],
    [decodeTransitionRow, encodeTransitionRow, transitionRow],
  ]) {
    const p = good(read(fixture(), ctx));
    bad(write({ ...p, context: { ...ctx, environment: "production" } }, ctx));
    bad(write({ ...p, schemaVersion: 2 }, ctx));
    bad(write({ ...p, synthetic_extra: true }, ctx));
  }
  const s = good(decodeRuleStateRow(stateRow(), null, ctx));
  bad(encodeRuleStateRow({ ...s, latestIncidentId: "missing" }, ctx));
});

test("errors contain no arbitrary row value or thrown exception message", () => {
  const marker = "SYNTHETIC_VALUE_MUST_NOT_APPEAR";
  const r = { ...policyRow(), revision: marker };
  const result = decodeDraftPolicyRow(r, ctx);
  bad(result);
  assert.equal(JSON.stringify(result).includes(marker), false);
  const proxied = new Proxy({}, { ownKeys() { throw new Error(marker); } });
  const failure = decodeIncidentRow(proxied, ctx);
  bad(failure);
  assert.equal(JSON.stringify(failure).includes(marker), false);
});

test("historical snapshots never become approval authority or enabled monitoring", async () => {
  good(decodeHistoricalPolicyRow(approvedRow(), ctx));
  assert.deepEqual(await denyApproval(approvalActor, ctx),
    { allowed: false, reason: "approval-capability-not-configured" });
  const status = disabledMonitoringStatus();
  assert.equal(status.assessment, "Unknown");
  assert.equal(status.engineState, "disabled");
  assert.equal(status.evaluatedAt, null);
});
