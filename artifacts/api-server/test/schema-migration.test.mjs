import { test } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import * as schemas from "../../../lib/api-zod/src/generated/api.ts";
const { z } = createRequire(new URL("../../../lib/api-zod/package.json", import.meta.url))("zod");

// Synthetic contract corpus, captured with Zod 3 before migrating the generator.
// No application server, real account, or database is involved.
const when = "2026-01-01T12:00:00.000Z";
const member = {
  id: "fixture-member", name: "Fixture", email: "fixture@example.test",
  role: "Family Member", createdAt: when, updatedAt: when,
};
const reading = {
  id: "fixture-reading", deviceId: "fixture-pi", temperature: 28, salinity: "Low",
  depth: 1.4, cameraStatus: "Online", safetyNetStatus: "Lowered", recordedAt: when,
};
const samples = [
  undefined, null, false, 0, "", "fixture", [], {}, [null], { id: 123 },
  { id: "fixture" }, { id: null },
  { name: "Fixture", email: "fixture@example.test", role: "Family Member" },
  { name: "", email: "not-an-email", role: "Owner" },
  { name: "Fixture", phone: "+123456789", relationship: "Family" },
  { name: "Fixture", phone: "+123456789" },
  { role: "Owner", name: "Fixture", email: "fixture@example.test" },
  { status: "Raised" }, { status: "Lowered" }, { status: "invalid" },
  { status: "Responded", response: "Fixture" }, { status: "False alarm" },
  { safetyNetDeviceId: "fixture-net" }, { safetyNetDeviceId: "" },
  { emergencyAlerts: true, safetyNetUpdates: false, waterConditionAlerts: true },
  { notificationsEnabled: true, twoStepVerificationEnabled: false },
  member, [member], { ...member, role: "Owner" },
  { ...member, createdAt: null }, { ...member, updatedAt: "not-a-date" },
  { ...member, extra: "must be stripped" },
  reading, [reading], { ...reading, temperature: null }, { ...reading, depth: "1.4" },
  { status: "Safe", riskScore: 0, message: "Safe", updatedAt: when, sensorReading: reading },
  { id: "fixture-alert", alertType: "Test", riskScore: 92, time: "15:00",
    occurredAt: when, status: "Active", response: null, category: "Test", safetyNetStatus: "Raised" },
];
function normalize(value) {
  return value === undefined ? { undefined: true } : JSON.parse(JSON.stringify(value));
}
function contractResults() {
  return Object.fromEntries(Object.entries(schemas)
    .filter(([, schema]) => typeof schema?.safeParse === "function")
    .map(([name, schema]) => [name, samples.map(input => {
      const result = schema.safeParse(input);
      return result.success ? { success: true, data: normalize(result.data) } : { success: false };
    })]));
}
const baselinePath = new URL("./fixtures/zod3-contract-baseline.json", import.meta.url);
if (process.argv.includes("--capture-zod3-baseline")) {
  assert.equal(schemas.CreateFamilyMemberBody._def.typeName, "ZodObject",
    "Baseline capture is allowed only before migration, using Zod 3");
  writeFileSync(baselinePath, JSON.stringify(contractResults(), null, 2) + "\n");
} else {
  test("Zod 4 preserves contract behavior except rejecting a missing required path ID", () => {
    const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
    const actual = contractResults();
    // Reviewed additions from the telemetry, sensor-incident and monitoring
    // operations in OpenAPI. Keep the historical Zod 3 corpus unchanged and
    // retain an exact export-set check: missing or unreviewed schemas still fail.
    assert.deepEqual(Object.keys(actual), [
      ...Object.keys(baseline),
      "ActOnSensorIncidentBody",
      "ActOnSensorIncidentParams",
      "ActOnSensorIncidentResponse",
      "CreateEsp32TelemetryBody",
      "CreateEsp32TelemetryResponse",
      "GetEsp32TelemetryResponse",
      "GetEsp32TelemetryResponseItem",
      "GetPoolMonitoringStatusResponse",
      "GetSensorIncidentHistoryParams",
      "GetSensorIncidentHistoryQueryParams",
      "GetSensorIncidentHistoryResponse",
      "GetSensorIncidentParams",
      "GetSensorIncidentResponse",
      "ListSensorIncidentsParams",
      "ListSensorIncidentsQueryParams",
      "ListSensorIncidentsResponse",
      // Reviewed Stage 5 simulation-only motor API operations.
      "CreateSafetyNetCommandBody",
      "CreateSafetyNetCommandResponse",
      "GetSafetyNetCommandParams",
      "GetSafetyNetCommandQueryParams",
      "GetSafetyNetCommandResponse",
      "GetSafetyNetCommandHistoryParams",
      "GetSafetyNetCommandHistoryQueryParams",
      "GetSafetyNetCommandHistoryResponse",
      "GetSafetyNetControlStatusQueryParams",
      "GetSafetyNetControlStatusResponse",
      "ListSafetyNetCommandsQueryParams",
      "ListSafetyNetCommandsResponse",
    ].sort());
    const unexpected = [];
    for (const [name, cases] of Object.entries(baseline)) {
      cases.forEach((before, index) => {
        const after = actual[name][index];
        if (isDeepStrictEqual(before, after)) return;
        // Zod 3 coerced a missing required route ID into the literal string
        // "undefined". No valid URL loses its ID; Zod 4 correctly rejects it.
        if (name.endsWith("Params") && before.success
          && before.data?.id === "undefined" && after.success === false) return;
        unexpected.push({ name, index, before, after });
      });
    }
    assert.deepEqual(unexpected, []);
    assert.ok(Object.keys(baseline).length >= 50);
  });
  test("missing required path IDs fail instead of becoming the string undefined", () => {
    assert.equal(schemas.GetAlertParams.safeParse({}).success, false);
    assert.deepEqual(schemas.GetAlertParams.parse({ id: "fixture-alert" }), { id: "fixture-alert" });
  });
  test("invalid member, contact, reading and alert inputs fail without schema exceptions", () => {
    for (const [name, input] of [
      ["CreateFamilyMemberBody", { name: "Fixture", email: "invalid", role: "Owner" }],
      ["CreateEmergencyContactBody", { name: "", phone: "" }],
      ["CreatePoolSensorReadingBody", { ...reading, temperature: null }],
      ["UpdateAlertBody", { status: "invalid" }],
    ]) assert.equal(schemas[name].safeParse(input).success, false, name);
  });
  test("patched Zod 4 can stop hostile array validation without building an issue per item", () => {
    const result = z.array(z.number()).max(32).safeParse(Array(50_000).fill(null), { abortEarly: true });
    assert.equal(result.success, false);
    assert.ok(result.error.issues.length <= 2, "Invalid collections must not produce unbounded issue lists");
  });
}
