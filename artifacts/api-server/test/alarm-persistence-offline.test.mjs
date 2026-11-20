/** SYNTHETIC codec fixtures only. No approved safety settings or real identities. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  decodeDraftPolicy, decodeHistoricalPolicy, checkCurrentEvaluationEligibility,
  decodeRuleState, decodeIncident, decodeTransition,
  decodePostgresBigint, decodePostgresTimestamp, encodePostgresTimestamp,
} from "../src/services/alarms/persistence-codecs.ts";
import {
  DEFAULT_APPROVAL_CAPABILITY, denyApproval, AlarmPersistenceError, AlarmVersionConflict,
} from "../src/services/alarms/persistence-types.ts";
import { disabledMonitoringStatus } from "../src/services/alarms/foundation.ts";
// Runner bundles the actual codec source again with ONLY current eligibility
// mocked stricter. This is not a reference codec or a production injection path.
import * as futureRules from "test:future-policy-codecs";

const ctx = { environment: "development", poolScope: "sedad-existing-pool",
  deviceId: "synthetic-pi", ruleKey: "synthetic-rule" };
const user = { environment: "development", issuer: "https://synthetic.invalid",
  subject: "synthetic-subject", internalUserId: "synthetic-user" };
const approvalActor = { ...user, roleAtApproval: "synthetic-role-not-a-permission" };
const hash = "a".repeat(64);
const clone = value => structuredClone(value);
function draft() {
  return { schemaVersion: 1, context: clone(ctx), policyId: "synthetic-policy", revision: 1,
    rowVersion: 1, createdAt: 0, createdActor: clone(user), approvalState: "Draft",
    config: {}, calibrationSnapshot: null, approval: null };
}
function policy() {
  return { ...draft(), approvalState: "Approved",
    config: { metric: "temperature", kind: "threshold", severity: "Warning", unit: "°C",
      direction: "high", trip: 100, recover: 90, triggerDurationMs: 10, triggerSamples: 2,
      recoveryDurationMs: 10, recoverySamples: 2, maxSampleGapMs: 20,
      validDiagnostics: ["synthetic-ok"], faultDiagnostics: ["synthetic-fault"], calibrationProposal: null },
    approval: { actor: clone(approvalActor), approvedAt: 1000, reference: "synthetic-review", contentDigest: hash } };
}
function waterPolicy() {
  const p = policy();
  const proposal = { id: "synthetic-calibration", deviceId: ctx.deviceId,
    installationId: "synthetic-installation", inputField: "distance", inputUnit: "cm",
    outputUnit: "m", scale: -0.01, offset: 2, inputMin: 0, inputMax: 200,
    uncertaintyMetres: 0.1, expiresAt: 2000 };
  p.config = { ...p.config, metric: "water-level", unit: "m", trip: 1.5, recover: 1.2,
    calibrationProposal: clone(proposal) };
  p.calibrationSnapshot = { ...proposal, schemaVersion: 1, approvedBy: user.internalUserId,
    approvedAt: 1000, approvalActor: clone(approvalActor), approvalReference: "synthetic-review" };
  return p;
}
function incident(status = "Active") {
  const ack = status === "Acknowledged";
  return { schemaVersion: 1, context: clone(ctx), createdAt: 11, updatedAt: 100,
    acknowledgedActor: ack ? clone(user) : null,
    incident: { id: "synthetic-incident", status, activatedAt: 11,
      acknowledgedAt: ack ? 50 : null, acknowledgedBy: ack ? user.internalUserId : null,
      closedAt: null, policyId: "synthetic-policy", policyRevision: 1,
      version: ack ? 2 : 1, lastEventAt: ack ? 50 : 11 } };
}
function state() {
  return { schemaVersion: 1, context: clone(ctx), rowVersion: 2, updatedAt: 100,
    state: { key: JSON.stringify([ctx.poolScope, ctx.deviceId, ctx.ruleKey]),
      policyId: "synthetic-policy", policyRevision: 1, retiredPolicyIds: ["retired-synthetic-policy"],
      lastSequence: 2, lastObservedAt: 11, breachSince: 1, breachSamples: 2,
      recoverySince: null, recoverySamples: 0, condition: "breach" },
    latestIncidentId: "synthetic-incident", latestIncident: incident() };
}
function transition() {
  return { schemaVersion: 1, context: clone(ctx), id: "synthetic-transition",
    resultingVersion: 2, recordedAt: 100,
    transition: { incidentId: "synthetic-incident", from: "Active", to: "Acknowledged",
      at: 50, actorId: user.internalUserId, reason: "Synthetic acknowledgment", observationId: null },
    actor: clone(user), idempotency: { key: "synthetic-action", requestFingerprint: hash } };
}
function invalid(result) {
  assert.equal(result.ok, false);
  assert.ok(result.issues.length > 0);
  assert.equal("value" in result, false);
}

test("partial and empty Draft configurations decode without invented settings or approval", () => {
  for (const config of [{}, { metric: "temperature" }, { calibrationProposal: { inputField: "distance" } }]) {
    const result = decodeDraftPolicy({ ...draft(), config }, ctx);
    assert.equal(result.ok, true);
    assert.deepEqual(result.value.config, config);
    assert.equal(result.value.approval, null);
    assert.equal(result.value.calibrationSnapshot, null);
  }
});

test("Drafts reject malformed supplied fields, unknown credential fields and forged approval", () => {
  for (const config of [{ triggerSamples: 0 }, { triggerDurationMs: -1 }, { trip: NaN },
    { recover: Infinity }, { validDiagnostics: "synthetic-ok" }, { faultDiagnostics: [null] },
    { calibrationProposal: { scale: 0 } }, { calibrationProposal: { deviceId: "other" } },
    { password: "synthetic-only-not-a-credential" }]) {
    invalid(decodeDraftPolicy({ ...draft(), config }, ctx));
  }
  invalid(decodeDraftPolicy({ ...draft(), approval: policy().approval }, ctx));
  invalid(decodeDraftPolicy({ ...draft(), calibrationSnapshot: waterPolicy().calibrationSnapshot }, ctx));
});

test("approved policy and calibration decode after expiry but fail current eligibility", () => {
  const input = waterPolicy();
  const history = decodeHistoricalPolicy(input, ctx);
  assert.equal(history.ok, true);
  assert.deepEqual(history.value.calibrationSnapshot, input.calibrationSnapshot);
  assert.equal(checkCurrentEvaluationEligibility(input, ctx, 1999).eligible, true);
  const expired = checkCurrentEvaluationEligibility(input, ctx, 2000);
  assert.equal(expired.eligible, false);
  assert.equal(expired.reason, "not-currently-eligible");
});

test("current eligibility is separate from shape/history and never enables monitoring", () => {
  assert.equal(checkCurrentEvaluationEligibility(policy(), ctx, 999).eligible, false);
  assert.equal(checkCurrentEvaluationEligibility(policy(), ctx, 1000).eligible, true);
  assert.equal(checkCurrentEvaluationEligibility(policy(), ctx, NaN).eligible, false);
  assert.equal(checkCurrentEvaluationEligibility(draft(), ctx, 1000).reason, "invalid-storage");
  const status = disabledMonitoringStatus();
  assert.equal(status.assessment, "Unknown");
  assert.equal(status.engineState, "disabled");
  assert.equal(status.evaluatedAt, null);
});

test("historical decoding rejects incomplete or invalid-at-approval policies", () => {
  const missing = policy(); delete missing.config.maxSampleGapMs;
  const invalidBand = policy(); invalidBand.config.recover = 100;
  const badUnit = policy(); badUnit.config.unit = "ppm";
  const badApproval = policy(); badApproval.approval.approvedAt = -1;
  const alreadyExpired = waterPolicy(); alreadyExpired.config.calibrationProposal.expiresAt = 1000;
  alreadyExpired.calibrationSnapshot.expiresAt = 1000;
  for (const input of [draft(), missing, invalidBand, badUnit, badApproval, alreadyExpired])
    invalid(decodeHistoricalPolicy(input, ctx));
});

test("calibration snapshot must match the reviewed values and joint approval provenance", () => {
  for (const mutate of [
    p => { p.calibrationSnapshot.scale = -0.02; },
    p => { p.calibrationSnapshot.deviceId = "other"; },
    p => { p.calibrationSnapshot.approvedBy = "other"; },
    p => { p.calibrationSnapshot.approvedAt = 999; },
    p => { p.calibrationSnapshot.approvalActor.subject = "other"; },
    p => { p.calibrationSnapshot.approvalReference = "other"; },
    p => { p.calibrationSnapshot.uncertaintyMetres = -1; },
    p => { delete p.calibrationSnapshot.installationId; },
    p => { p.calibrationSnapshot = null; },
  ]) {
    const p = waterPolicy(); mutate(p);
    invalid(decodeHistoricalPolicy(p, ctx));
  }
  const unexpected = policy(); unexpected.calibrationSnapshot = waterPolicy().calibrationSnapshot;
  invalid(decodeHistoricalPolicy(unexpected, ctx));
});

test("decoded snapshots are detached and frozen; later input edits cannot reinterpret them", () => {
  const input = waterPolicy();
  const result = decodeHistoricalPolicy(input, ctx);
  assert.equal(result.ok, true);
  input.calibrationSnapshot.scale = 42;
  input.config.validDiagnostics.push("changed");
  assert.equal(result.value.calibrationSnapshot.scale, -0.01);
  assert.deepEqual(result.value.config.validDiagnostics, ["synthetic-ok"]);
  assert.throws(() => { result.value.calibrationSnapshot.scale = 0; }, TypeError);
  assert.throws(() => { result.value.config.validDiagnostics.push("changed"); }, TypeError);
});

test("every envelope is bound to the caller's explicit expected rule context", () => {
  for (const [decode, fixture] of [[decodeDraftPolicy, draft], [decodeHistoricalPolicy, policy],
    [decodeRuleState, state], [decodeIncident, incident], [decodeTransition, transition]]) {
    for (const changed of [
      { environment: "production" }, { poolScope: "other" }, { deviceId: "other" }, { ruleKey: "other" },
    ]) {
      invalid(decode(fixture(), { ...ctx, ...changed }));
      invalid(decode({ ...fixture(), context: { ...ctx, ...changed } }, ctx));
    }
    invalid(decode(fixture(), undefined));
    invalid(decode({ ...fixture(), schemaVersion: 99 }, ctx));
  }
});

test("actor snapshots are structural only, credential-free, and environment-bound", () => {
  for (const mutate of [
    p => { p.approval.actor.environment = "production"; },
    p => { p.approval.actor.issuer = "http://synthetic.invalid"; },
    p => { p.approval.actor.issuer = "https://synthetic:fake@synthetic.invalid"; },
    p => { p.approval.actor.issuer = "https://synthetic.invalid/?token=synthetic"; },
    p => { p.approval.actor.subject = ""; },
    p => { p.approval.actor.token = "synthetic-only"; },
    p => { delete p.approval.actor.roleAtApproval; },
    p => { p.approval.contentDigest = "not-a-digest"; },
  ]) {
    const p = policy(); mutate(p); invalid(decodeHistoricalPolicy(p, ctx));
  }
  const production = policy();
  production.context.environment = "production";
  production.createdActor.environment = "production";
  production.approval.actor.environment = "production";
  assert.equal(decodeHistoricalPolicy(production, { ...ctx, environment: "production" }).ok, true);
});

test("default approval denies all roles; typed persistence errors contain no input values", async () => {
  for (const role of ["Owner", "Admin", "Member", "unrecognized"]) {
    assert.deepEqual(await denyApproval({ ...user, role }, ctx), DEFAULT_APPROVAL_CAPABILITY);
  }
  assert.equal(DEFAULT_APPROVAL_CAPABILITY.allowed, false);
  assert.equal(Object.isFrozen(DEFAULT_APPROVAL_CAPABILITY), true);
  for (const code of ["INVALID_STORAGE_DATA", "VERSION_CONFLICT", "SCOPE_MISMATCH", "APPROVAL_DENIED", "NOT_FOUND"]) {
    const error = new AlarmPersistenceError(code);
    assert.ok(error instanceof Error);
    assert.equal(error.code, code);
    assert.equal(typeof error.message, "string");
    assert.ok(error.message.length > 0);
    assert.equal(error.message.includes("synthetic-subject"), false);
  }
  const expected = { state: { kind: "existing", rowVersion: 2 }, incidentVersion: 1 };
  const conflict = new AlarmVersionConflict(expected);
  assert.ok(conflict instanceof AlarmPersistenceError);
  assert.equal(conflict.code, "VERSION_CONFLICT");
  assert.deepEqual(conflict.expected, expected);
});

test("strict state round-trip retains identity, retired IDs, counters and ordering metadata", () => {
  const input = state();
  const result = decodeRuleState(JSON.parse(JSON.stringify(input)), ctx);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, input);
  assert.equal(Object.isFrozen(result.value.state.retiredPolicyIds), true);
  // A replacement policy may retain a still-open incident from an older policy.
  input.state.policyId = "replacement";
  input.state.policyRevision = 2;
  input.state.retiredPolicyIds.push("synthetic-policy");
  assert.equal(decodeRuleState(input, ctx).ok, true);
});

test("missing state or incident identity/order metadata never initializes replacement state", () => {
  for (const key of Object.keys(state().state)) {
    const input = state(); delete input.state[key]; invalid(decodeRuleState(input, ctx));
  }
  for (const key of ["latestIncidentId", "latestIncident", "rowVersion", "updatedAt"]) {
    const input = state(); delete input[key]; invalid(decodeRuleState(input, ctx));
  }
  const noWatermark = state(); delete noWatermark.latestIncident.incident.lastEventAt;
  invalid(decodeRuleState(noWatermark, ctx));
  invalid(decodeRuleState(null, ctx));
});

test("state rejects bad cursors, retirement lists, windows, counters and dangling incident links", () => {
  for (const patch of [
    { key: "other" }, { policyRevision: 0 }, { lastSequence: -2 }, { lastSequence: Number.MAX_SAFE_INTEGER + 1 },
    { lastSequence: "2" }, { lastObservedAt: null }, { retiredPolicyIds: undefined },
    { retiredPolicyIds: ["synthetic-policy"] }, { retiredPolicyIds: ["same", "same"] },
    { retiredPolicyIds: new Array(1) }, { breachSamples: -1 }, { breachSince: null },
    { breachSince: 12 }, { recoverySamples: 1 }, { condition: "unknown" },
    { breachSince: null, breachSamples: 0 },
    { lastSequence: -1, lastObservedAt: null, breachSince: null, breachSamples: 0, condition: "unknown" },
  ]) invalid(decodeRuleState({ ...state(), state: { ...state().state, ...patch } }, ctx));
  for (const patch of [{ latestIncidentId: "other" }, { latestIncident: null }, { updatedAt: 10 }])
    invalid(decodeRuleState({ ...state(), ...patch }, ctx));
  const wrongContext = state(); wrongContext.latestIncident.context.deviceId = "other";
  invalid(decodeRuleState(wrongContext, ctx));
});

test("a genuine initial state is accepted only when all explicit metadata is present", () => {
  const input = state();
  input.state = { ...input.state, lastSequence: -1, lastObservedAt: null, breachSince: null,
    breachSamples: 0, recoverySince: null, recoverySamples: 0, condition: "unknown" };
  input.latestIncidentId = null;
  input.latestIncident = null;
  input.rowVersion = 0;
  assert.equal(decodeRuleState(input, ctx).ok, true);
  delete input.state.retiredPolicyIds;
  invalid(decodeRuleState(input, ctx));
});

test("acknowledged state may have an action watermark newer than its last observation", () => {
  const input = state(); input.latestIncident = incident("Acknowledged");
  const result = decodeRuleState(input, ctx);
  assert.equal(result.ok, true);
  assert.equal(result.value.latestIncident.incident.lastEventAt, 50);
  assert.equal(result.value.state.lastObservedAt, 11);
});

test("incident decoder preserves closed history and rejects inconsistent lifecycle fields", () => {
  const closed = incident("Acknowledged");
  closed.incident.status = "Resolved"; closed.incident.closedAt = 75;
  closed.incident.lastEventAt = 75; closed.incident.version = 3;
  assert.equal(decodeIncident(closed, ctx).ok, true);
  for (const patch of [
    { closedAt: 40 }, { lastEventAt: 60 }, { acknowledgedBy: "other" },
    { acknowledgedAt: null }, { version: 0 }, { version: 1 }, { version: 2 },
    { status: "Active" }, { policyRevision: 0 },
  ]) invalid(decodeIncident({ ...closed, incident: { ...closed.incident, ...patch } }, ctx));
  invalid(decodeIncident({ ...closed, acknowledgedActor: null }, ctx));
});

test("transition history validates user provenance, versions, ordering and action keys", () => {
  assert.equal(decodeTransition(transition(), ctx).ok, true);
  for (const patch of [{ actor: null }, { resultingVersion: 1 }, { recordedAt: 49 },
    { idempotency: { key: "action", requestFingerprint: "invalid" } }]) {
    invalid(decodeTransition({ ...transition(), ...patch }, ctx));
  }
  for (const patch of [{ from: "Resolved" }, { actorId: "other" }, { to: "Active" },
    { reason: "" }, { reason: "x".repeat(1001) }, { observationId: "unexpected" }]) {
    invalid(decodeTransition({ ...transition(), transition: { ...transition().transition, ...patch } }, ctx));
  }
});

test("system transitions cannot acquire user actors and must reference observation evidence", () => {
  const activation = transition();
  activation.resultingVersion = 1;
  activation.transition = { ...activation.transition, from: null, to: "Active", at: 11,
    actorId: null, observationId: "synthetic-observation" };
  activation.actor = null; activation.idempotency = null;
  assert.equal(decodeTransition(activation, ctx).ok, true);
  invalid(decodeTransition({ ...activation, actor: clone(user) }, ctx));
  invalid(decodeTransition({ ...activation, idempotency: transition().idempotency }, ctx));
  activation.transition.observationId = null;
  invalid(decodeTransition(activation, ctx));
});

test("PostgreSQL bigint conversion is exact and never rounds, coerces fractions or accepts overflow", () => {
  for (const value of [0, 2, 2n, "2", "9007199254740991"]) {
    const result = decodePostgresBigint(value);
    assert.equal(result.ok, true);
    assert.equal(result.value, Number(value));
  }
  assert.equal(decodePostgresBigint("-1", -1).value, -1);
  for (const value of [null, undefined, "", " 2", "+2", "02", "-0", "2.0", "2e3",
    "9007199254740992", 9007199254740992n, -1, 1.5, NaN, Infinity, {}, true]) {
    invalid(decodePostgresBigint(value));
  }
  invalid(decodePostgresBigint(1, NaN));
});

test("timestamp conversion accepts explicit UTC/offset PG text without timezone guessing", () => {
  const epoch = Date.parse("2026-11-19T09:00:00.123Z");
  for (const value of [epoch, new Date(epoch), "2026-11-19T12:00:00.123+03:00",
    "2026-11-19 09:00:00.123000+00", "2026-11-19T12:00:00.123+0300"]) {
    const result = decodePostgresTimestamp(value);
    assert.equal(result.ok, true);
    assert.equal(result.value, epoch);
  }
  assert.equal(encodePostgresTimestamp(epoch).value, "2026-11-19T09:00:00.123Z");
  assert.equal(decodePostgresTimestamp("2024-02-29T00:00:00Z").ok, true);
});

test("timestamp decoder rejects invalid dates, infinity, ambiguous time and precision loss", () => {
  for (const value of ["2026-02-30T00:00:00Z", "2026-02-29T00:00:00Z", "2026-11-19",
    "2026-11-19T09:00:00", "2026-11-19T24:00:00Z", "2026-11-19T09:00:00+24",
    "2026-11-19T09:00:00.123001Z", "infinity", "-infinity", new Date(NaN),
    NaN, Infinity, 1.5, 8_640_000_000_000_001, {}, null]) invalid(decodePostgresTimestamp(value));
});

test("missing root fields and hostile non-JSON shapes return sanitized failures without throwing", () => {
  for (const [decode, fixture] of [[decodeDraftPolicy, draft], [decodeHistoricalPolicy, policy],
    [decodeRuleState, state], [decodeIncident, incident], [decodeTransition, transition]]) {
    for (const key of Object.keys(fixture())) {
      const input = fixture(); delete input[key]; invalid(decode(input, ctx));
    }
    for (const input of [undefined, [], "synthetic-value", Object.create({ inherited: true }),
      new Proxy({}, { getPrototypeOf() { throw new Error("synthetic-error-not-for-output"); } })]) {
      const result = decode(input, ctx);
      invalid(result);
      assert.equal(JSON.stringify(result).includes("synthetic-error-not-for-output"), false);
    }
  }
  let accessed = false;
  const input = draft();
  Object.defineProperty(input, "config", { get() { accessed = true; throw new Error("not evaluated"); } });
  invalid(decodeDraftPolicy(input, ctx));
  assert.equal(accessed, false);
  const mapping = ["synthetic-ok"];
  Object.defineProperty(mapping, "0", { get() { accessed = true; return "synthetic-ok"; } });
  invalid(decodeDraftPolicy({ ...draft(), config: { validDiagnostics: mapping } }, ctx));
  assert.equal(accessed, false);
});

test("cross-policy incidents require an explicit retired origin without repairing the input", () => {
  const input = state();
  input.state.policyId = "replacement-policy";
  input.state.retiredPolicyIds = [];
  const before = clone(input);
  invalid(decodeRuleState(input, ctx));
  assert.deepEqual(input, before);
  input.state.retiredPolicyIds = ["synthetic-policy"];
  assert.equal(decodeRuleState(input, ctx).ok, true);
});

test("same-policy incident revision cannot exceed current revision; older origins remain readable", () => {
  const input = state();
  input.latestIncident.incident.policyRevision = 2;
  invalid(decodeRuleState(input, ctx));
  input.state.policyRevision = 2;
  assert.equal(decodeRuleState(input, ctx).ok, true);
  input.state.policyRevision = 3;
  assert.equal(decodeRuleState(input, ctx).ok, true);
});

test("observation watermark cannot lead incident events but acknowledgment may lead observations", () => {
  const input = state();
  input.latestIncident = incident("Acknowledged"); // action at 50, observation at 11
  assert.equal(decodeRuleState(input, ctx).ok, true);
  input.state.lastObservedAt = 75; // storage updatedAt=100 cannot hide this contradiction
  invalid(decodeRuleState(input, ctx));
  input.latestIncident.incident.lastEventAt = 75;
  assert.equal(decodeRuleState(input, ctx).ok, true);
});

test("incident lifecycle versions are exact, including direct and acknowledged closures", () => {
  const active = incident();
  const acknowledged = incident("Acknowledged");
  const direct = incident();
  direct.incident.status = "Resolved"; direct.incident.closedAt = 20;
  direct.incident.lastEventAt = 20; direct.incident.version = 2;
  const afterAck = incident("Acknowledged");
  afterAck.incident.status = "False alarm"; afterAck.incident.closedAt = 60;
  afterAck.incident.lastEventAt = 60; afterAck.incident.version = 3;
  for (const valid of [active, acknowledged, direct, afterAck]) {
    assert.equal(decodeIncident(valid, ctx).ok, true);
    for (const version of [0, 1, 2, 3, 4, 99]) {
      if (version !== valid.incident.version)
        invalid(decodeIncident({ ...valid, incident: { ...valid.incident, version } }, ctx));
    }
  }
  for (const [fixture, expectedVersion] of [[direct, 2], [afterAck, 3]]) {
    for (const status of ["Resolved", "False alarm"]) {
      assert.equal(decodeIncident({ ...fixture, incident: {
        ...fixture.incident, status, version: expectedVersion,
      } }, ctx).ok, true);
    }
  }
});

test("transition versions follow every legal v1 edge and reject oversized or mismatched versions", () => {
  const edges = [[null, "Active", 1], ["Active", "Acknowledged", 2],
    ["Active", "Resolved", 2], ["Active", "False alarm", 2],
    ["Acknowledged", "Resolved", 3], ["Acknowledged", "False alarm", 3]];
  for (const [from, to, version] of edges) {
    const input = transition();
    const human = to === "Acknowledged" || to === "False alarm";
    Object.assign(input.transition, { from, to, actorId: human ? user.internalUserId : null,
      observationId: human ? null : "synthetic-observation" });
    input.actor = human ? clone(user) : null;
    input.idempotency = human ? transition().idempotency : null;
    input.resultingVersion = version;
    assert.equal(decodeTransition(input, ctx).ok, true);
    for (const wrong of [0, 1, 2, 3, 4, 99]) {
      if (wrong !== version) invalid(decodeTransition({ ...input, resultingVersion: wrong }, ctx));
    }
  }
});

// Complete complement of the six valid edges in the 5-source x 4-target v1 graph.
// null is an initial source, never a lifecycle status or a valid target.
const invalidV1TransitionEdges = [
  [null, "Acknowledged"], [null, "Resolved"], [null, "False alarm"],
  ["Active", "Active"],
  ["Acknowledged", "Active"], ["Acknowledged", "Acknowledged"],
  ["Resolved", "Active"], ["Resolved", "Acknowledged"],
  ["Resolved", "Resolved"], ["Resolved", "False alarm"],
  ["False alarm", "Active"], ["False alarm", "Acknowledged"],
  ["False alarm", "Resolved"], ["False alarm", "False alarm"],
];
for (const [from, to] of invalidV1TransitionEdges) {
  test(`v1 transition graph rejects ${from === null ? "initial" : from} -> ${to}`, () => {
    const input = transition();
    const human = to === "Acknowledged" || to === "False alarm";
    Object.assign(input.transition, { from, to, actorId: human ? user.internalUserId : null,
      observationId: human ? null : "synthetic-observation" });
    input.actor = human ? clone(user) : null;
    input.idempotency = human ? transition().idempotency : null;
    // Satisfy the codec's version rule so rejection cannot be blamed on version.
    input.resultingVersion = from === null ? 1 : from === "Active" ? 2 : 3;
    const result = decodeTransition(input, ctx);
    invalid(result);
    assert.equal(result.issues[0].path, "$.transition");
    assert.equal(result.issues[0].kind, "invariant");

    // Same provenance/time/evidence also passes on a legal edge: no malformed
    // supporting fields may mask a missing graph rejection.
    const validFrom = to === "Active" ? null : "Active";
    const control = { ...input, resultingVersion: validFrom === null ? 1 : 2,
      transition: { ...input.transition, from: validFrom } };
    assert.equal(decodeTransition(control, ctx).ok, true);
  });
}

test("canonical encoded timestamps cannot be changed by Date setters or input mutation", () => {
  const input = new Date("2026-11-19T09:00:00.123Z");
  const result = encodePostgresTimestamp(input);
  assert.equal(result.ok, true);
  const encoded = result.value;
  assert.equal(typeof encoded, "string");
  input.setTime(NaN);
  assert.equal(result.value, "2026-11-19T09:00:00.123Z");
  assert.throws(() => Date.prototype.setTime.call(encoded, 0), TypeError);
  assert.throws(() => { result.value = "changed"; }, TypeError);
  assert.equal(decodePostgresTimestamp(encoded).value, Date.parse("2026-11-19T09:00:00.123Z"));
});

test("encoder validates malformed, non-finite, ambiguous and precision-losing input", () => {
  for (const input of [new Date(NaN), NaN, Infinity, -Infinity, 1.5, null, undefined, {},
    true, "", "2026-11-19T09:00:00", "2026-11-19T09:00:00.123001Z"]) {
    invalid(encodePostgresTimestamp(input));
  }
});

test("all accepted timestamp forms round-trip at both four-digit UTC domain boundaries", () => {
  for (const canonical of ["0001-01-01T00:00:00.000Z", "9999-12-31T23:59:59.999Z",
    "1969-12-31T23:59:59.999Z", "2024-02-29T12:00:00.000Z"]) {
    const ms = Date.parse(canonical);
    for (const value of [canonical, ms, new Date(ms)]) {
      const encoded = encodePostgresTimestamp(value);
      assert.equal(encoded.ok, true);
      assert.equal(encoded.value, canonical);
      assert.equal(decodePostgresTimestamp(encoded.value).value, ms);
    }
  }
  assert.equal(encodePostgresTimestamp("0001-01-01T01:00:00+01:00").value, "0001-01-01T00:00:00.000Z");
  assert.equal(encodePostgresTimestamp("9999-12-31T22:59:59.999-01:00").value, "9999-12-31T23:59:59.999Z");
});

test("extended-year values and timezone shifts outside the common UTC domain are rejected", () => {
  for (const raw of ["0000-12-31T23:59:59.999Z", "+010000-01-01T00:00:00.000Z",
    "-000001-01-01T00:00:00.000Z"]) {
    for (const value of [raw, new Date(raw), Date.parse(raw)]) {
      invalid(decodePostgresTimestamp(value));
      invalid(encodePostgresTimestamp(value));
    }
  }
  for (const value of ["0001-01-01T00:00:00+00:01", "9999-12-31T23:59:59.999-00:01"]) {
    invalid(decodePostgresTimestamp(value));
    invalid(encodePostgresTimestamp(value));
  }
});

test("versioned historical decoding remains readable when current eligibility becomes stricter", () => {
  for (const input of [policy(), waterPolicy()]) {
    assert.equal(checkCurrentEvaluationEligibility(input, ctx, 1500).eligible, true);
    assert.deepEqual(futureRules.decodeHistoricalPolicy(input, ctx), decodeHistoricalPolicy(input, ctx));
    const current = futureRules.checkCurrentEvaluationEligibility(input, ctx, 1500);
    assert.equal(current.eligible, false);
    assert.equal(current.reason, "not-currently-eligible");
  }
  assert.equal(futureRules.decodeHistoricalPolicy(waterPolicy(), ctx).ok, true);
  assert.equal(futureRules.checkCurrentEvaluationEligibility(waterPolicy(), ctx, 3000).eligible, false);
});

test("versioned historical invariants still reject corrupt v1 settings independently of current rules", () => {
  const badDiagnostics = policy(); badDiagnostics.config.faultDiagnostics = ["synthetic-ok"];
  const emptyDiagnostics = policy(); emptyDiagnostics.config.validDiagnostics = [];
  const missingCalibration = policy(); missingCalibration.config.metric = "water-level";
  missingCalibration.config.unit = "m";
  const badHysteresis = policy(); badHysteresis.config.recover = 101;
  for (const input of [badDiagnostics, emptyDiagnostics, missingCalibration, badHysteresis]) {
    invalid(decodeHistoricalPolicy(input, ctx));
    invalid(futureRules.decodeHistoricalPolicy(input, ctx));
  }
});

test("invalid data, version conflict and closed-transaction errors remain distinct and sanitized", () => {
  const invalidData = new AlarmPersistenceError("INVALID_STORAGE_DATA");
  const conflict = new AlarmVersionConflict({ state: { kind: "existing", rowVersion: 7 }, incidentVersion: 2 });
  const closed = new AlarmPersistenceError("TRANSACTION_CLOSED");
  assert.equal(new Set([invalidData.code, conflict.code, closed.code]).size, 3);
  assert.match(invalidData.message, /invalid|unavailable/);
  assert.match(conflict.message, /changed/);
  assert.match(closed.message, /no longer active/);
  const input = policy();
  input.approval.actor.issuer = "https://synthetic-sensitive-marker:fake@synthetic.invalid";
  const result = decodeHistoricalPolicy(input, ctx);
  invalid(result);
  assert.equal(JSON.stringify(result).includes("synthetic-sensitive-marker"), false);
  assert.equal(Object.isFrozen(result), true);
});
