/**
 * TEST-ONLY composition, not a sensor-processing service.
 * Production has pure reducers and persistence but no ingestion/evaluation bridge.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile, stat, realpath } from "node:fs/promises";
import { dirname, basename } from "node:path";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { is, SQL } from "drizzle-orm";
import { CreateEsp32TelemetryBody } from "../../../lib/api-zod/src/generated/api.ts";
import { poolAlerts } from "../../../lib/db/src/schema/pool-alerts.ts";
import { evaluateRule } from "../src/services/alarms/evaluator.ts";
import { observationFromTelemetry, receiptQuality } from "../src/services/alarms/quality.ts";
import { checkCurrentEvaluationEligibility } from "../src/services/alarms/persistence-codecs.ts";
import { disabledMonitoringStatus } from "../src/services/alarms/foundation.ts";
import { PostgresAlarmRepository } from "../src/repositories/alarms/postgres-alarm-repository.ts";
import { withSyntheticIncidentApi } from "./sensor-incident-api.test.mjs";

const B = Date.parse("2026-11-28T18:30:00.000Z");
const path = c => `/api/pool/devices/${encodeURIComponent(c.deviceId)}/sensor-rules/${encodeURIComponent(c.ruleKey)}/incidents`;
const syntheticThreshold = { kind: "threshold", direction: "high", trip: 42, recover: 40, maxSampleGapMs: 1000 };
const freshness = { enrolledAt: B, startupGraceMs: 5, staleAfterMs: 10, missingAfterMs: 20 };
const clone = value => structuredClone(value);

export function registerSyntheticSensorFlowTests({ pool, writerPool, repo, fixture, bootstrap, readState, options, count }) {
  let serial = 0;
  async function policy(c, at) {
    const stored = await repo.getPolicy(c, { policyId: "synthetic-policy", revision: 1 });
    const eligible = checkCurrentEvaluationEligibility(stored, c, at);
    assert.equal(eligible.eligible, true);
    return eligible.policy;
  }
  function packet(c, temperature = 43, diagnostic = "synthetic-only-valid") {
    return CreateEsp32TelemetryBody.parse({ deviceId: c.deviceId, temperature, tds: 300,
      voltage: 1.2, distance: null, water_depth: null, ai_status: "synthetic-not-connected",
      net_status: "synthetic-unknown", temperature_status: diagnostic,
      tds_status: "synthetic-only-valid", distance_status: "synthetic-only-fault" });
  }
  async function fromPacket(c, at, sequence, temperature = 43, diagnostic = "synthetic-only-valid") {
    return observationFromTelemetry(await policy(c, at), packet(c, temperature, diagnostic),
      { id: `flow-observation-${++serial}`, sequence, receivedAt: at });
  }
  async function accept(c, observation) {
    // This is the explicitly missing production orchestration boundary.
    // Compose existing functions only here; never export/wire this into src/.
    const prior = await readState(c);
    const domain = { ...clone(prior.state), incident: clone(prior.latestIncident?.incident ?? null) };
    const evaluated = evaluateRule(await policy(c, observation.at), domain, observation, `flow-incident-${++serial}`);
    if (evaluated.ignored) return evaluated;
    const { incident, ...state } = evaluated.state;
    const savedIncident = incident ? {
      schemaVersion: 1, context: c, incident, createdAt: incident.activatedAt, updatedAt: observation.at,
      acknowledgedActor: prior.latestIncident?.acknowledgedActor ?? null,
    } : null;
    const next = { ...clone(prior), state, rowVersion: prior.rowVersion + 1, updatedAt: observation.at,
      latestIncidentId: incident?.id ?? null, latestIncident: savedIncident };
    const transition = evaluated.transition ? {
      schemaVersion: 1, context: c, id: `flow-transition-${++serial}`,
      resultingVersion: incident.version, recordedAt: observation.at,
      actor: null, idempotency: null, transition: evaluated.transition,
    } : null;
    await repo.withRuleTransaction(c, { state: { kind: "existing", rowVersion: prior.rowVersion },
      incidentVersion: prior.latestIncident?.incident.version ?? null },
    tx => tx.writeAtomically({ kind: transition ? "incident-transition" : savedIncident ? "incident-update" : "state-only",
      state: next, incident: savedIncident, transition }));
    return evaluated;
  }
  async function triggered(config = syntheticThreshold) {
    const c = await fixture(true, config);
    await bootstrap(c);
    await accept(c, await fromPacket(c, B + 100, 0));
    return c;
  }
  const api = (config, work) => withSyntheticIncidentApi({ pool: writerPool, options }, config, work);
  const command = s => ({ action: "acknowledge", reason: "Synthetic integration action",
    idempotencyKey: "flow-ack-key", expectedStateVersion: s.rowVersion,
    expectedIncidentVersion: s.latestIncident.incident.version });

  test("synthetic flow: actual reducer → atomic storage → HTTP lifecycle and immutable replay", async () => {
    // Source-defined legacy table only; no operational database/manual workflow.
    const t = getTableConfig(poolAlerts), dialect = new PgDialect();
    assert.equal(t.foreignKeys.length + t.indexes.length + t.checks.length + t.primaryKeys.length, 0);
    await pool.query(`CREATE TABLE public.pool_alerts (${t.columns.map(c => {
      let sql = `"${c.name}" ${c.getSQLType()}${c.primary ? " PRIMARY KEY" : ""}${c.notNull ? " NOT NULL" : ""}`;
      if (c.default !== undefined) {
        const value = is(c.default, SQL) ? dialect.sqlToQuery(c.default) : { sql: `'${String(c.default).replaceAll("'", "''")}'`, params: [] };
        assert.deepEqual(value.params, []);
        sql += ` DEFAULT ${value.sql}`;
      }
      return sql;
    }).join(",")})`);
    await pool.query(`INSERT INTO pool_alerts(id,alert_type,risk_score,status,category,occurred_at)
      VALUES('flow-legacy-manual','Test',0,'Active','Test',$1)`, [new Date(B)]);
    const legacy = (await pool.query("SELECT * FROM pool_alerts")).rows;
    const c = await triggered();
    const duplicate = await fromPacket(c, B + 101, 1);
    await accept(c, duplicate); // A new breach updates evidence, not incident count.
    const beforeDuplicate = await readState(c);
    assert.equal((await accept(c, duplicate)).ignored, true);
    assert.equal((await accept(c, { ...duplicate, sequence: 2, at: B + 99 })).ignored, true);
    assert.deepEqual(await readState(c), beforeDuplicate);
    assert.equal(await count(c, "sensor_incidents"), 1);
    const id = beforeDuplicate.latestIncidentId, input = command(beforeDuplicate);
    const transcript = { schemaVersion: 1, source: "disposable-synthetic-http-only",
      monitoring: disabledMonitoringStatus(),
      scope: { deviceId: c.deviceId, ruleKey: c.ruleKey }, incidentId: id, actionInput: input };
    await api({ now: B + 200 }, async (request, config) => {
      const get = async suffix => {
        const result = await request(`${path(c)}${suffix}`);
        assert.equal(result.status, 200); return result.body;
      };
      transcript.activeList = await get("");
      transcript.activeDetails = await get(`/${id}`);
      transcript.activeHistory = await get(`/${id}/history`);
      const replies = await Promise.all([request(`${path(c)}/${id}/actions`, input),
        request(`${path(c)}/${id}/actions`, input)]);
      assert.equal(replies[0].status, 200); assert.deepEqual(replies[0], replies[1]);
      transcript.receipt = replies[0].body;
      assert.equal(transcript.receipt.receipt.status, "Acknowledged");
      await accept(c, await fromPacket(c, B + 210, 2, 38));
      transcript.resolvedDetails = await get(`/${id}`);
      transcript.resolvedList = await get("");
      transcript.resolvedHistory = await get(`/${id}/history`);
      assert.equal(transcript.resolvedDetails.incident.status, "Resolved");
      assert.deepEqual((await request(`${path(c)}/${id}/actions`, input)).body, transcript.receipt);
      assert.deepEqual(await get(`/${id}`), transcript.resolvedDetails);
      config.allowed = false;
      assert.equal((await request(`${path(c)}/${id}/actions`, input)).status, 403);
    });
    const restarted = new PostgresAlarmRepository(writerPool, options);
    assert.equal((await restarted.getIncident(c, id)).incident.status, "Resolved");
    assert.equal(await count(c, "sensor_incident_transitions"), 3);
    await assert.rejects(writerPool.query("UPDATE sensor_incident_transitions SET idempotency_key=idempotency_key WHERE incident_id=$1", [id]),
      error => error.code === "42501");
    assert.deepEqual((await pool.query("SELECT * FROM pool_alerts")).rows, legacy);
    assert.equal(disabledMonitoringStatus().assessment, "Unknown");
    const output = process.env.SEDAD_SYNTHETIC_CONTRACT_FILE;
    if (output) {
      assert.match(output, /^\/tmp\/sedad-synthetic-flow-[^/]+\/contract\.json$/);
      assert.equal(basename(output), "contract.json");
      assert.equal(await realpath(dirname(output)), dirname(output));
      assert.equal((await stat(dirname(output))).mode & 0o077, 0);
      await writeFile(output, JSON.stringify(transcript), { flag: "wx", mode: 0o600 });
    }
  });

  for (const kind of ["sensor-fault", "stale", "missing"]) {
    test(`synthetic flow: ${kind} quality creates and recovers a durable health incident`, async () => {
      const c = await fixture(true, { kind, maxSampleGapMs: 1000 });
      await bootstrap(c);
      const observation = kind === "sensor-fault"
        ? await fromPacket(c, B + 25, 0, 28, "synthetic-only-fault")
        : { id: `flow-health-${++serial}`, sequence: 0, at: B + 25, value: null,
            quality: receiptQuality(freshness, kind === "stale" ? B + 10 : null, B + 25) };
      assert.equal(observation.value, null);
      assert.equal(observation.quality, kind === "sensor-fault" ? "Fault" : kind === "stale" ? "Stale" : "Missing");
      await accept(c, observation);
      const s = await readState(c);
      assert.equal(s.latestIncident.incident.status, "Active");
      await api({}, async request => {
        const result = await request(`${path(c)}/${s.latestIncidentId}`);
        assert.equal(result.status, 200); assert.equal(result.body.incident.status, "Active");
      });
      await accept(c, await fromPacket(c, B + 30, 1, 28));
      assert.equal((await readState(c)).latestIncident.incident.status, "Resolved");
    });
  }
  test("synthetic flow: unknown diagnostics and invalid packets cannot become safe evidence", async () => {
    const c = await fixture(true, syntheticThreshold);
    await bootstrap(c);
    const before = await readState(c);
    assert.throws(() => packet(c, null));
    assert.deepEqual(await readState(c), before);
    const observation = await fromPacket(c, B + 100, 0, 28, "unmapped-synthetic-diagnostic");
    assert.equal(observation.quality, "Unknown"); assert.equal(observation.value, null);
    await accept(c, observation);
    assert.equal(await count(c, "sensor_incidents"), 0);
    assert.equal((await readState(c)).state.condition, "unknown");
    assert.equal(disabledMonitoringStatus().assessment, "Unknown");
  });
  test("synthetic flow: lost COMMIT response, fingerprint conflict and current authorization", async () => {
    const c = await triggered(), s = await readState(c), input = command(s), endpoint = `${path(c)}/${s.latestIncidentId}/actions`;
    await api({ now: B + 200, loseCommitReply: true }, async (request, config) => {
      assert.equal((await request(endpoint, input)).status, 503);
      assert.equal((await readState(c)).latestIncident.incident.status, "Acknowledged");
      const retry = await request(endpoint, input);
      assert.equal(retry.status, 200);
      assert.deepEqual(await request(endpoint, input), retry);
      assert.equal((await request(endpoint, { ...input, reason: "Changed fingerprint" })).status, 409);
      config.allowed = false;
      assert.equal((await request(endpoint, input)).status, 403);
      config.subject = null;
      assert.equal((await request(path(c))).status, 401);
    });
    assert.equal(await count(c, "sensor_incident_transitions"), 2);
  });
  test("synthetic flow: competing actions commit once; unconfigured delivery remains unavailable", async () => {
    const c = await triggered(), s = await readState(c), input = command(s);
    await api({ now: B + 200 }, async request => {
      const endpoint = `${path(c)}/${s.latestIncidentId}/actions`;
      const replies = await Promise.all([request(endpoint, input),
        request(endpoint, { ...input, action: "false-alarm", idempotencyKey: "flow-other-key" })]);
      assert.deepEqual(replies.map(r => r.status).sort(), [200, 409]);
    });
    assert.equal(await count(c, "sensor_incident_transitions"), 2);
    await api({ noStore: true }, async request => {
      const unavailable = await request(path(c));
      assert.equal(unavailable.status, 503);
      assert.equal(unavailable.body.code, "ALARM_STORAGE_NOT_CONFIGURED");
    });
  });
}
