import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateRule } from "../src/services/alarms/evaluator.ts";
import { initialRuleState, ruleIdentity } from "../src/services/alarms/types.ts";
import { policyErrors } from "../src/services/alarms/policy-validation.ts";
import { observationFromTelemetry, receiptQuality } from "../src/services/alarms/quality.ts";
import { actOnIncident, IncidentConflict } from "../src/services/alarms/lifecycle.ts";
import { disabledMonitoringStatus } from "../src/services/alarms/foundation.ts";
import { isUserAllowed, userAuthorization, LEGACY_POOL_SCOPE } from "../src/middleware/user-authorization.ts";
import router from "../src/routes/sensor-alarms.ts";

// All numbers and statuses below are SYNTHETIC algorithm fixtures, NOT approved pool thresholds.
const base = {
  id: "synthetic-policy", revision: 1, poolScope: LEGACY_POOL_SCOPE,
  deviceId: "synthetic-pi", ruleKey: "synthetic-temperature-high",
  state: "Approved", approvedBy: "synthetic-approver", approvedAt: 0,
  metric: "temperature", kind: "threshold", severity: "Warning", unit: "°C",
  direction: "high", trip: 100, recover: 90,
  triggerDurationMs: 10, triggerSamples: 2,
  recoveryDurationMs: 10, recoverySamples: 2, maxSampleGapMs: 20,
  validDiagnostics: ["synthetic-ok"], faultDiagnostics: ["synthetic-failed"], calibration: null,
};
const packet = {
  deviceId: base.deviceId, temperature: 101, tds: 30, voltage: 1,
  distance: null, water_depth: null, ai_status: "not-connected", net_status: "unknown",
  temperature_status: "synthetic-ok", tds_status: "synthetic-ok", distance_status: "synthetic-ok",
};
const sample = (sequence, at, value = 100, quality = "Valid") =>
  ({ id: `synthetic-${sequence}`, sequence, at, value, quality });
function step(policy, previous, observation, id = "synthetic-incident") {
  return evaluateRule(policy, previous, observation, id);
}
function active(policy = base) {
  return step(policy, step(policy, initialRuleState(policy), sample(1, 1)).state, sample(2, 11)).state;
}

test("disabled release has no policy, evaluation or implicit safety claim", () => {
  assert.deepEqual(disabledMonitoringStatus(), {
    assessment: "Unknown", scope: "configured-sensor-monitoring", engineState: "disabled",
    evaluatedAt: null, reasons: [
      "Automatic sensor alarms are disabled.",
      "Thresholds, diagnostics, timing and calibration require explicit approval.",
      "Durable storage and restart-safe processing have not been activated.",
    ], physicalSampleFreshnessVerified: false, manualTestAlertsAvailable: true,
  });
});

test("draft, missing approval, bad units, timings and hysteresis cannot activate", () => {
  for (const patch of [
    { state: "Draft" }, { approvedBy: null }, { approvedAt: 1000 },
    { unit: "ppm" }, { trip: null }, { recover: 100 }, { triggerSamples: 0 },
    { triggerDurationMs: -1 }, { maxSampleGapMs: 0 }, { revision: 0 },
    { validDiagnostics: ["same"], faultDiagnostics: ["same"] },
  ]) {
    const policy = { ...base, ...patch };
    assert.ok(policyErrors(policy, 11).length);
    const result = active(policy);
    assert.equal(result.incident, null);
    assert.equal(result.condition, "unknown");
  }
  assert.deepEqual(policyErrors(base, 11), []);
});

test("high boundary requires BOTH persistence count and duration", () => {
  let state = initialRuleState(base);
  assert.equal(step(base, state, sample(1, 1, 99.999)).state.condition, "hold");
  state = step(base, state, sample(1, 1)).state;
  assert.equal(state.incident, null);
  state = step(base, state, sample(2, 5)).state;
  assert.equal(state.incident, null);
  const result = step(base, state, sample(3, 11));
  assert.equal(result.transition.to, "Active");
  assert.equal(result.state.incident.activatedAt, 11);
});

test("low TDS rule uses approved units and inclusive inverse boundaries", () => {
  const policy = { ...base, metric: "tds", unit: "ppm", direction: "low", trip: 10, recover: 20 };
  let result = step(policy, initialRuleState(policy), sample(1, 1, 10));
  result = step(policy, result.state, sample(2, 11, 10));
  assert.equal(result.transition.to, "Active");
  result = step(policy, result.state, sample(3, 21, 20));
  result = step(policy, result.state, sample(4, 31, 20));
  assert.equal(result.transition.to, "Resolved");
});

test("duplicate/out-of-order work cannot create another incident or change newer state", () => {
  const state = active();
  for (const observation of [sample(2, 11), sample(1, 1), sample(3, 10)]) {
    const result = step(base, state, observation, "must-not-create");
    assert.equal(result.ignored, true);
    assert.equal(result.state, state);
    assert.equal(result.transition, null);
  }
  const repeated = step(base, state, sample(3, 21), "another-id");
  assert.equal(repeated.transition, null);
  assert.equal(repeated.state.incident.id, state.incident.id);
});

test("hysteresis and invalid gaps cannot resolve an open incident", () => {
  let state = active();
  for (const observation of [
    sample(3, 21, 95), sample(4, 31, null, "Unknown"),
    sample(5, 41, null, "Fault"), sample(6, 51, null, "Stale"),
    sample(7, 61, null, "Missing"), sample(8, 71, NaN),
    sample(9, 81, Infinity),
  ]) {
    state = step(base, state, observation).state;
    assert.equal(state.incident.status, "Active");
  }
  state = step(base, state, sample(10, 91, 90)).state;
  assert.equal(state.incident.status, "Active");
  assert.equal(step(base, state, sample(11, 101, 90)).transition.to, "Resolved");
});

test("large gaps restart persistence; approved revision changes do not clear old incidents", () => {
  let state = step(base, initialRuleState(base), sample(1, 1)).state;
  state = step(base, state, sample(2, 31)).state;
  assert.equal(state.incident, null);
  state = step(base, state, sample(3, 41)).state;
  const revised = { ...base, revision: 2, id: "revised-policy" };
  assert.equal(ruleIdentity(base), ruleIdentity(revised));
  state = step(revised, state, sample(4, 51, 90)).state;
  state = step(revised, state, sample(5, 61, 90)).state;
  assert.equal(state.incident.status, "Active");
});

test("same-revision policy replacement and revision advancement require fresh evidence", () => {
  for (const replacement of [
    { ...base, id: "replacement-policy" },
    { ...base, revision: 2 },
  ]) {
    const before = step(base, initialRuleState(base), sample(1, 1)).state;
    const result = step(replacement, before, sample(2, 11));
    assert.equal(result.state.incident, null);
    assert.equal(result.state.policyId, replacement.id);
    assert.equal(result.state.policyRevision, replacement.revision);
    assert.equal(result.state.breachSince, 11);
    assert.equal(result.state.breachSamples, 1);
    assert.equal(before.policyId, base.id);
    assert.deepEqual(before.retiredPolicyIds, []);
    assert.equal(step(replacement, result.state, sample(3, 21)).transition.to, "Active");
  }
});

test("revision rollback is unavailable and cannot resume old evidence or resolve an incident", () => {
  const newer = { ...base, revision: 2 };
  let state = active();
  state = step(newer, state, sample(3, 21, 90)).state;
  const rejected = step(base, state, sample(4, 31, 90));
  assert.equal(rejected.unavailableReason, "policy-rollback");
  assert.equal(rejected.transition, null);
  assert.equal(rejected.state.condition, "unknown");
  assert.equal(rejected.state.policyRevision, 2);
  assert.equal(rejected.state.incident.status, "Active");
  assert.equal(rejected.state.incident.policyRevision, 1);
  assert.equal(rejected.state.recoverySamples, 0);
  assert.equal(rejected.state.lastSequence, state.lastSequence);
});

test("retired policy IDs cannot be reactivated, even with a higher revision", () => {
  const replacement = { ...base, id: "replacement-policy" };
  let state = active();
  state = step(replacement, state, sample(3, 21, 90)).state;
  assert.deepEqual(state.retiredPolicyIds, [base.id]);
  for (const candidate of [base, { ...base, revision: 10 }]) {
    const rejected = step(candidate, state, sample(4, 31, 90));
    assert.equal(rejected.unavailableReason, "retired-policy");
    assert.equal(rejected.transition, null);
    assert.equal(rejected.state.policyId, replacement.id);
    assert.equal(rejected.state.incident.id, state.incident.id);
    assert.equal(rejected.state.incident.status, "Active");
  }
  // Normal observations under the replacement cannot silently close the old incident either.
  assert.equal(step(replacement, state, sample(4, 31, 90)).transition, null);
});

test("older serialized state without policy identity or event metadata is unavailable, not inferred", () => {
  for (const missing of ["policyId", "policyRevision", "retiredPolicyIds"]) {
    const state = active();
    delete state[missing];
    const result = step(base, state, sample(3, 21));
    assert.equal(result.unavailableReason, "state-unavailable");
    assert.equal(result.transition, null);
    assert.equal(result.state.incident.status, "Active");
  }
  const state = active();
  delete state.incident.lastEventAt;
  assert.equal(step(base, state, sample(3, 21)).unavailableReason, "state-unavailable");
});

test("every missing policy field and malformed runtime shape returns invalid/unavailable without throwing", () => {
  const missingFields = Object.keys(base).map(key => {
    const input = { ...base };
    delete input[key];
    return input;
  });
  const malformed = [
    null, undefined, [], "policy", 1, true, {},
    ...missingFields,
    ...[null, {}, "synthetic-ok", 1, [null], [1], [""], new Array(1)]
      .flatMap(mapping => [
        { ...base, validDiagnostics: mapping }, { ...base, faultDiagnostics: mapping },
      ]),
    { ...base, metric: {} }, { ...base, direction: [] }, { ...base, trip: NaN },
    { ...base, recover: Infinity }, { ...base, triggerSamples: "2" },
    ...[undefined, [], "calibration", 1, {}, { inputField: "distance" }]
      .map(calibration => ({ ...base, calibration })),
  ];
  for (const input of malformed) {
    assert.ok(policyErrors(input, 21).length > 0);
    const before = active();
    const result = step(input, before, sample(3, 21, 90));
    assert.equal(result.unavailableReason, "invalid-policy");
    assert.ok(result.errors.length > 0);
    assert.equal(result.state.condition, "unknown");
    assert.equal(result.transition, null);
    assert.equal(result.state.incident.status, "Active");
    assert.equal(result.state.recoverySamples, 0);
    assert.equal(before.condition, "breach");
    const observation = observationFromTelemetry(input, packet, { id: "invalid", sequence: 3, receivedAt: 21 });
    assert.equal(observation.quality, "Unknown");
    assert.equal(observation.value, null);
    assert.equal(observation.unavailableReason, "invalid-policy");
  }
  assert.ok(policyErrors(base, NaN).length > 0);
  assert.equal(receiptQuality(null, null, 21), "Unknown");
});

test("quality mapping preserves null and raw units, ignores AI/net and never guesses status", () => {
  const meta = { id: "synthetic", sequence: 1, receivedAt: 1 };
  assert.equal(observationFromTelemetry(base, packet, meta).value, 101);
  for (const value of [null, NaN, Infinity, -Infinity]) {
    assert.equal(observationFromTelemetry(base, { ...packet, temperature: value }, meta).quality, "Unknown");
  }
  assert.equal(observationFromTelemetry(base, { ...packet, temperature_status: "other" }, meta).quality, "Unknown");
  assert.equal(observationFromTelemetry(base, { ...packet, temperature_status: "synthetic-failed" }, meta).quality, "Fault");
  assert.equal(observationFromTelemetry(base, { ...packet, deviceId: "unrelated" }, meta).value, null);
  assert.deepEqual(observationFromTelemetry(base, packet, meta),
    observationFromTelemetry(base, { ...packet, ai_status: "anything", net_status: "anything" }, meta));
});

test("water level requires calibrated source, scope, validity and uncertainty", () => {
  const calibration = {
    id: "synthetic-calibration", deviceId: base.deviceId, installationId: "synthetic-installation",
    inputField: "distance", inputUnit: "cm", outputUnit: "m", scale: -0.01, offset: 2,
    inputMin: 0, inputMax: 200, uncertaintyMetres: 0.1,
    approvedBy: "synthetic-approver", approvedAt: 0, expiresAt: 1000,
  };
  const policy = { ...base, metric: "water-level", unit: "m", trip: 1.5, recover: 1.2, calibration };
  assert.deepEqual(policyErrors(policy, 1), []);
  assert.ok(policyErrors({ ...policy, calibration: null }, 1).length);
  assert.ok(policyErrors({ ...policy, calibration: { ...calibration, deviceId: "other" } }, 1).length);
  assert.ok(policyErrors(policy, 1000).length);
  const meta = { id: "test", sequence: 1, receivedAt: 1 };
  assert.equal(observationFromTelemetry(policy, packet, meta).value, null);
  assert.equal(observationFromTelemetry(policy, { ...packet, distance: 50 }, meta).value, 1.5);
  assert.equal(observationFromTelemetry(policy, { ...packet, distance: 201 }, meta).value, null);
  assert.equal(step(policy, initialRuleState(policy), sample(1, 1, 1.41)).state.condition, "breach");
});

test("fault/stale/missing rules stay distinct and only valid evidence permits recovery", () => {
  for (const [kind, quality] of [["sensor-fault", "Fault"], ["stale", "Stale"], ["missing", "Missing"]]) {
    const policy = { ...base, kind };
    let state = step(policy, initialRuleState(policy), sample(1, 1, null, quality)).state;
    state = step(policy, state, sample(2, 11, null, quality)).state;
    assert.equal(state.incident.status, "Active");
    state = step(policy, state, sample(3, 21, null, "Unknown")).state;
    assert.equal(state.incident.status, "Active");
    state = step(policy, state, sample(4, 31, 1)).state;
    assert.equal(step(policy, state, sample(5, 41, 1)).transition.to, "Resolved");
  }
});

test("receipt freshness has explicit inclusive stale/missing/grace boundaries", () => {
  const config = { enrolledAt: 0, startupGraceMs: 10, staleAfterMs: 20, missingAfterMs: 40 };
  assert.equal(receiptQuality(config, null, 9), "Unknown");
  assert.equal(receiptQuality(config, null, 10), "Missing");
  assert.equal(receiptQuality(config, 0, 19), "Valid");
  assert.equal(receiptQuality(config, 0, 20), "Stale");
  assert.equal(receiptQuality(config, 0, 40), "Missing");
  assert.equal(receiptQuality(config, 41, 40), "Unknown");
  assert.equal(receiptQuality(config, NaN, 40), "Unknown");
  assert.equal(receiptQuality({ ...config, missingAfterMs: 20 }, 0, 40), "Unknown");
});

test("acknowledgment is not resolution; versions and actor/reason checks fail closed", () => {
  const incident = active().incident;
  const action = { type: "acknowledge", actorId: "verified-fixture", at: 12, expectedVersion: 1, reason: "Seen" };
  const result = actOnIncident(incident, action);
  assert.equal(result.incident.status, "Acknowledged");
  assert.equal(result.incident.closedAt, null);
  assert.equal(incident.status, "Active");
  assert.equal(actOnIncident(result.incident, { ...action, expectedVersion: 2 }).transition, null);
  assert.throws(() => actOnIncident(result.incident, action), IncidentConflict);
  assert.throws(() => actOnIncident(incident, { ...action, actorId: "" }));
  assert.throws(() => actOnIncident(incident, { ...action, type: "resolve" }));
  assert.throws(() => actOnIncident(result.incident, {
    ...action, type: "false-alarm", expectedVersion: 2, at: 11,
  }));
  const state = { ...active(), incident: result.incident };
  assert.equal(step(base, state, sample(3, 21)).state.incident.status, "Acknowledged");
});

test("delayed recovery cannot precede acknowledgment; fresh evidence after acknowledgment can resolve", () => {
  const before = active();
  const acknowledged = actOnIncident(before.incident, {
    type: "acknowledge", actorId: "verified-fixture", at: 100, expectedVersion: 1, reason: "Seen",
  });
  let state = { ...before, incident: acknowledged.incident };
  for (const observation of [sample(3, 21, 90), sample(4, 31, 90)]) {
    const result = step(base, state, observation);
    assert.equal(result.ignored, true);
    assert.equal(result.transition, null);
    assert.equal(result.state, state);
    assert.equal(result.state.incident.lastEventAt, 100);
  }
  state = step(base, state, sample(5, 101, 90)).state;
  assert.equal(state.incident.status, "Acknowledged");
  const recovered = step(base, state, sample(6, 111, 90));
  assert.equal(recovered.transition.to, "Resolved");
  assert.equal(recovered.state.incident.closedAt, 111);
  assert.equal(recovered.state.incident.lastEventAt, 111);
  assert.equal(before.incident.lastEventAt, 11);
});

test("acknowledgment resets pre-action recovery evidence and rejects backdated actions", () => {
  let state = step(base, active(), sample(3, 21, 90)).state;
  assert.equal(state.recoverySamples, 1);
  const action = { type: "acknowledge", actorId: "verified-fixture", at: 20,
    expectedVersion: 1, reason: "Seen" };
  assert.throws(() => actOnIncident(state.incident, action));
  state = { ...state, incident: actOnIncident(state.incident, { ...action, at: 26 }).incident };
  const delayed = step(base, state, sample(4, 25, 90));
  assert.equal(delayed.ignored, true);
  state = step(base, state, sample(5, 31, 90)).state;
  assert.equal(state.incident.status, "Acknowledged");
  assert.equal(state.recoverySamples, 1);
  assert.equal(state.recoverySince, 31);
  assert.equal(step(base, state, sample(6, 41, 90)).transition.to, "Resolved");
});

test("a delayed breach cannot reopen a false alarm before its disposition timestamp", () => {
  const before = active();
  const closed = actOnIncident(before.incident, {
    type: "false-alarm", actorId: "verified-fixture", at: 100, expectedVersion: 1, reason: "Disputed",
  });
  const state = { ...before, incident: closed.incident };
  const delayed = step(base, state, sample(3, 21), "must-not-create");
  assert.equal(delayed.ignored, true);
  assert.equal(delayed.transition, null);
  assert.equal(delayed.state.incident.status, "False alarm");
  assert.equal(delayed.state.incident.closedAt, 100);
});

test("false alarm never counts as recovery and cannot silence the next unsafe observation", () => {
  const state = active();
  const result = actOnIncident(state.incident, {
    type: "false-alarm", actorId: "verified-fixture", at: 12, expectedVersion: 1, reason: "Disputed",
  });
  assert.equal(result.transition.to, "False alarm");
  const next = step(base, { ...state, incident: result.incident }, sample(3, 21), "new-incident");
  assert.equal(next.state.condition, "breach");
  assert.equal(next.state.incident.id, "new-incident");
});

test("serialized state survives a simulated restart without reopening or losing acknowledgment", () => {
  let state = active();
  state.incident = actOnIncident(state.incident, {
    type: "acknowledge", actorId: "verified-fixture", at: 12, expectedVersion: 1, reason: "Seen",
  }).incident;
  const restored = JSON.parse(JSON.stringify(state));
  const result = step(base, restored, sample(3, 21), "must-not-create");
  assert.equal(result.transition, null);
  assert.equal(result.state.incident.status, "Acknowledged");
  assert.throws(() => step({ ...base, deviceId: "other" }, restored, sample(4, 31)));
});

test("monitoring read requires approved pool user; mutations and unknown subroutes deny", async () => {
  const principal = { userId: "synthetic-user", name: "Fixture", role: "Member", poolScope: LEGACY_POOL_SCOPE };
  const path = "/pool/monitoring-status";
  for (const role of ["Owner", "Admin", "Member"]) {
    assert.equal(isUserAllowed({ ...principal, role }, "GET", path), true);
  }
  assert.equal(isUserAllowed({ ...principal, poolScope: "other" }, "GET", path), false);
  assert.equal(isUserAllowed(principal, "POST", path), false);
  assert.equal(isUserAllowed(principal, "GET", `${path}/extra`), false);
  for (const [subject, approved, expected] of [[null, null, 401], ["subject", null, 403], ["subject", principal, 200]]) {
    let status = 200, nextCalls = 0, payload;
    const res = { locals: {}, status(n) { status = n; return this; }, json(v) { payload = v; } };
    const req = { method: "GET", path };
    await userAuthorization({ subject: () => subject, findPrincipal: async () => approved })(req, res, () => nextCalls++);
    assert.equal(status, expected);
    assert.equal(nextCalls, expected === 200 ? 1 : 0);
    if (expected === 200) {
      const route = router.stack.find(layer => layer.route?.path === path).route;
      route.stack[0].handle(req, res, () => {});
      assert.equal(payload.assessment, "Unknown");
      assert.equal(payload.engineState, "disabled");
    }
  }
});
