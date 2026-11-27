/** Real PostgreSQL, synthetic data only, runner-owned local Unix socket ONLY. */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFile, realpath, stat } from "node:fs/promises";
import { resolve, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import pg from "pg";
import {
  PostgresAlarmRepository, AlarmPostgresUnavailable, alarmRuleLockKey,
} from "../src/repositories/alarms/postgres-alarm-repository.ts";
import { encodePolicyRow } from "../src/repositories/alarms/postgres-row-mappers.ts";
import { POLICY_COLUMNS } from "../src/repositories/alarms/postgres-types.ts";
import { disabledMonitoringStatus } from "../src/services/alarms/foundation.ts";
import { registerSensorIncidentApiTests } from "./sensor-incident-api.test.mjs";
import "./user-authorization.test.mjs";
import { prepareAlarmTestSchema, alarmTestRoles } from "./alarm-postgres-test-schema.mjs";
import { registerAlarmSecurityTests, corruptAlarmReads } from "./alarm-postgres-security.test.mjs";
import { registerSyntheticSensorFlowTests } from "./synthetic-sensor-flow.test.mjs";

const configPath = process.env.SEDAD_ALARM_TEST_CONFIG;
if (!configPath) throw new Error("Disposable runner configuration required; no fallback.");
const config = JSON.parse(await readFile(configPath, "utf8"));
const home = await realpath(dirname(configPath));
const socket = await realpath(config.host);
assert.ok(home.startsWith(join(tmpdir(), "sedad-alarm-repo-")));
assert.equal(config.root, home);
assert.equal(socket, join(home, "socket"));
assert.equal(config.marker, "sedad-private-disposable-alarm-repository-v1");
assert.equal(config.database, "postgres");
assert.equal(config.port, 5432);
assert.equal((await stat(home)).mode & 0o077, 0);
assert.deepEqual(Object.keys(config).sort(),
  ["database", "host", "marker", "port", "root", "user"].sort());
assert.equal(typeof config.user, "string");
const bootstrapPool = new pg.Pool({ host: socket, port: config.port, database: config.database,
  user: config.user, max: 16, connectionTimeoutMillis: 2000, idleTimeoutMillis: 1000 });
bootstrapPool.on("error", () => {});
after(() => bootstrapPool.end());
const identity = await bootstrapPool.query("SELECT current_database() AS name,inet_server_addr() AS address");
assert.equal(identity.rows[0].name, "postgres");
assert.equal(identity.rows[0].address, null);
const source = process.env.SEDAD_ALARM_SOURCE_ROOT;
if (!source) throw new Error("Source root required.");
const { owner: pool, reader: readerPool, writer: writerPool } =
  await prepareAlarmTestSchema(bootstrapPool, pg, config, source);
after(async () => { await Promise.all([pool.end(), readerPool.end(), writerPool.end()]); });

const limits = { lockMs: 500, statementMs: 2000, idleMs: 3000, operationMs: 2500, acquireMs: 2000 };
const options = { now: () => 50, limits };
const repo = new PostgresAlarmRepository(writerPool, options);
let serial = 0;
const actor = Object.freeze({ environment: "development", issuer: "https://synthetic.invalid",
  subject: "synthetic-subject", internalUserId: "synthetic-user", role: "synthetic-untrusted-role" });
const snapshot = { environment: actor.environment, issuer: actor.issuer,
  subject: actor.subject, internalUserId: actor.internalUserId };
const clone = value => structuredClone(value);
const sameScope = c => [c.environment, c.poolScope, c.deviceId, c.ruleKey];
const where = "environment=$1 AND pool_scope=$2 AND device_id=$3 AND rule_key=$4";
const expected = (version, incidentVersion = null) => ({
  state: version === null ? { kind: "new" } : { kind: "existing", rowVersion: version }, incidentVersion,
});
const rejects = (operation, code) => assert.rejects(operation,
  error => error.code === code, `Expected ${code}`);
function draft(c) {
  return { schemaVersion: 1, context: c, policyId: "synthetic-policy", revision: 1,
    rowVersion: 1, createdAt: 0, createdActor: snapshot, approvalState: "Draft",
    config: {}, calibrationSnapshot: null, approval: null };
}
async function fixture(approved = true, syntheticConfig = {}) {
  const c = { environment: "development", poolScope: "sedad-existing-pool",
    deviceId: `synthetic-device-${++serial}`, ruleKey: "synthetic-rule" };
  await pool.query(`INSERT INTO public.pool_devices(id,name,type,status,last_seen)
    VALUES($1,'Synthetic Pi','Raspberry Pi','Offline',to_timestamp(0))`, [c.deviceId]);
  const p = approved ? { ...draft(c), approvalState: "Approved", config: {
    metric: "temperature", kind: "stale", severity: "Warning", unit: "°C",
    direction: null, trip: null, recover: null, triggerDurationMs: 0, triggerSamples: 1,
    recoveryDurationMs: 0, recoverySamples: 1, maxSampleGapMs: 10,
    validDiagnostics: ["synthetic-only-valid"], faultDiagnostics: ["synthetic-only-fault"],
    calibrationProposal: null, ...syntheticConfig,
  }, approval: { actor: { ...snapshot, roleAtApproval: "synthetic-not-a-permission" },
    approvedAt: 1, reference: "synthetic-test-review", contentDigest: "a".repeat(64) } } : draft(c);
  // Synthetic historical policy seed; NOT an approval path in the adapter.
  const mapped = encodePolicyRow(p, c);
  assert.equal(mapped.ok, true);
  await pool.query(`INSERT INTO public.alarm_policies(${POLICY_COLUMNS.join(",")})
    VALUES(${POLICY_COLUMNS.map((_, i) => `$${i + 1}`).join(",")})`,
  POLICY_COLUMNS.map(k => mapped.value[k]));
  return c;
}
function initial(c) {
  return { schemaVersion: 1, context: c, rowVersion: 0, updatedAt: 50,
    state: { key: JSON.stringify([c.poolScope, c.deviceId, c.ruleKey]), policyId: "synthetic-policy",
      policyRevision: 1, retiredPolicyIds: [], lastSequence: -1, lastObservedAt: null,
      breachSince: null, breachSamples: 0, recoverySince: null, recoverySamples: 0, condition: "unknown" },
    latestIncidentId: null, latestIncident: null };
}
async function bootstrap(c, store = repo) {
  const s = initial(c);
  await store.withRuleTransaction(c, expected(null), tx =>
    tx.writeAtomically({ kind: "state-only", state: s, incident: null, transition: null }));
  return s;
}
function activation(c, prior, at = 100, suffix = "a") {
  const incident = { schemaVersion: 1, context: c, createdAt: at, updatedAt: at,
    acknowledgedActor: null, incident: { id: `synthetic-incident-${suffix}`, status: "Active",
      activatedAt: at, acknowledgedAt: null, acknowledgedBy: null, closedAt: null,
      policyId: "synthetic-policy", policyRevision: 1, version: 1, lastEventAt: at } };
  return { kind: "incident-transition", incident,
    state: { ...clone(prior), rowVersion: prior.rowVersion + 1, updatedAt: at,
      state: { ...clone(prior.state), lastSequence: prior.state.lastSequence + 1,
        lastObservedAt: at, condition: "breach", breachSince: at, breachSamples: 1,
        recoverySince: null, recoverySamples: 0 },
      latestIncidentId: incident.incident.id, latestIncident: incident },
    transition: { schemaVersion: 1, context: c, id: `synthetic-transition-${suffix}`,
      resultingVersion: 1, recordedAt: at, actor: null, idempotency: null,
      transition: { incidentId: incident.incident.id, from: null, to: "Active",
        at, actorId: null, reason: "Synthetic activation", observationId: `synthetic-observation-${suffix}` } } };
}
async function active(c) {
  const s = await bootstrap(c), change = activation(c, s);
  await repo.withRuleTransaction(c, expected(0), tx => tx.writeAtomically(change));
  return change.state;
}
function action(c, prior, to = "Acknowledged", at = 110, key = "synthetic-key") {
  const incident = clone(prior.latestIncident);
  incident.updatedAt = at; incident.incident.status = to;
  incident.incident.version++; incident.incident.lastEventAt = at;
  if (to === "Acknowledged") {
    incident.incident.acknowledgedAt = at; incident.incident.acknowledgedBy = snapshot.internalUserId;
    incident.acknowledgedActor = snapshot;
  } else incident.incident.closedAt = at;
  const transition = { schemaVersion: 1, context: c, id: `synthetic-action-${key}`,
    resultingVersion: incident.incident.version, recordedAt: at, actor: snapshot,
    idempotency: { key, requestFingerprint: "b".repeat(64) },
    transition: { incidentId: incident.incident.id, from: prior.latestIncident.incident.status,
      to, at, actorId: snapshot.internalUserId, reason: "Synthetic user action", observationId: null } };
  return { kind: "incident-transition", incident, transition,
    state: { ...clone(prior), rowVersion: prior.rowVersion + 1, updatedAt: at,
      latestIncident: incident } };
}
async function readState(c) {
  const raw = await pool.query(`SELECT row_version FROM public.alarm_rule_states WHERE ${where}`, sameScope(c));
  const i = await pool.query(`SELECT incident_version FROM public.sensor_incidents
    WHERE ${where} AND incident_id=(SELECT latest_incident_id FROM public.alarm_rule_states WHERE ${where})`, sameScope(c));
  return repo.withRuleTransaction(c, expected(Number(raw.rows[0].row_version),
    i.rows.length ? Number(i.rows[0].incident_version) : null), async tx => (await tx.loadState()).state);
}
async function count(c, table) {
  assert.ok(["sensor_incidents", "sensor_incident_transitions"].includes(table));
  return Number((await pool.query(`SELECT count(*) AS n FROM public.${table} WHERE ${where}`, sameScope(c))).rows[0].n);
}

test("scoped reads, missing rows, bootstrap and immutable decoded state", async () => {
  const c = await fixture(false);
  assert.equal(await repo.getIncident(c, "absent"), null);
  assert.equal((await repo.getPolicy(c, { policyId: "synthetic-policy", revision: 1 })).approvalState, "Draft");
  assert.equal(await repo.getPolicy({ ...c, environment: "production" },
    { policyId: "synthetic-policy", revision: 1 }), null);
  await bootstrap(c);
  const s = await readState(c);
  assert.equal(s.rowVersion, 0); assert.ok(Object.isFrozen(s.state));
});
test("activation commits state, incident and transition on one connection", async () => {
  const c = await fixture(); await active(c);
  assert.equal(await count(c, "sensor_incidents"), 1);
  assert.equal(await count(c, "sensor_incident_transitions"), 1);
  assert.equal((await readState(c)).latestIncident.incident.status, "Active");
});
test("state-only writes preserve the full incident and history", async () => {
  const c = await fixture(), s = await active(c);
  await repo.withRuleTransaction(c, expected(1, 1), tx => tx.writeAtomically({
    kind: "state-only", state: { ...s, rowVersion: 2, updatedAt: 101 }, incident: null, transition: null,
  }));
  assert.deepEqual((await readState(c)).latestIncident, s.latestIncident);
  assert.equal(await count(c, "sensor_incident_transitions"), 1);
});
test("ordinary incident update advances observation without lifecycle version", async () => {
  const c = await fixture(), s = await active(c), i = clone(s.latestIncident);
  i.updatedAt = 105; i.incident.lastEventAt = 105;
  const state = { ...clone(s), rowVersion: 2, updatedAt: 105, latestIncident: i,
    state: { ...s.state, lastSequence: 1, lastObservedAt: 105, breachSamples: 2 } };
  await repo.withRuleTransaction(c, expected(1, 1), tx =>
    tx.writeAtomically({ kind: "incident-update", state, incident: i, transition: null }));
  assert.equal((await readState(c)).latestIncident.incident.version, 1);
  assert.equal(await count(c, "sensor_incident_transitions"), 1);
});
test("acknowledgment persists provenance and ordered transition history", async () => {
  const c = await fixture(), s = await active(c), change = action(c, s);
  await repo.withRuleTransaction(c, expected(1, 1), tx => tx.writeAtomically(change));
  const loaded = await readState(c);
  assert.equal(loaded.latestIncident.incident.acknowledgedAt, 110);
  assert.deepEqual(loaded.latestIncident.acknowledgedActor, snapshot);
  assert.equal((await repo.listTransitions(c, change.incident.incident.id, { limit: 10, cursor: null })).records.length, 2);
});
test("stale expected versions fail before callback; generic replay is not special-cased", async () => {
  const c = await fixture(), s = await active(c), change = action(c, s);
  await repo.withRuleTransaction(c, expected(1, 1), tx => tx.writeAtomically(change));
  let called = false;
  await rejects(() => repo.withRuleTransaction(c, expected(1, 1), async () => { called = true; }), "VERSION_CONFLICT");
  assert.equal(called, false);
  assert.equal(await count(c, "sensor_incident_transitions"), 2);
});
test("committed idempotency lookup preserves fingerprint and conflicting reuse is rejected", async () => {
  const c = await fixture(), s = await active(c), ack = action(c, s);
  await repo.withRuleTransaction(c, expected(1, 1), tx => tx.writeAtomically(ack));
  const close = action(c, ack.state, "False alarm", 120, "synthetic-key");
  close.transition.idempotency.requestFingerprint = "c".repeat(64);
  await rejects(() => repo.withRuleTransaction(c, expected(2, 2), async tx => {
    const saved = await tx.findActionTransition(s.latestIncidentId, "synthetic-key");
    assert.equal(saved.idempotency.requestFingerprint, "b".repeat(64));
    await tx.writeAtomically(close);
  }), "VERSION_CONFLICT");
  assert.equal(await count(c, "sensor_incident_transitions"), 2);
});
test("callback failure rolls back a completed atomic batch", async () => {
  const c = await fixture(), s = await bootstrap(c), change = activation(c, s);
  await rejects(() => repo.withRuleTransaction(c, expected(0), async tx => {
    await tx.writeAtomically(change); throw new Error("synthetic callback failure");
  }), "STORAGE_UNAVAILABLE");
  assert.equal(await count(c, "sensor_incidents"), 0);
  assert.equal((await readState(c)).rowVersion, 0);
});
test("swallowed transaction method errors still poison and roll back the transaction", async () => {
  const c = await fixture(), s = await bootstrap(c);
  await rejects(() => repo.withRuleTransaction(c, expected(0), async tx => {
    await tx.writeAtomically(activation(c, s));
    try { await tx.getIncident(""); } catch {}
  }), "INVALID_STORAGE_DATA");
  assert.equal(await count(c, "sensor_incidents"), 0);
});
test("rule and policy handles are closed after commit and rollback", async () => {
  const c = await fixture(); let rule, policy;
  await repo.withRuleTransaction(c, expected(null), async tx => { rule = tx; });
  await rejects(() => rule.loadState(), "TRANSACTION_CLOSED");
  await assert.rejects(repo.withPolicyTransaction(c, async tx => { policy = tx; throw new Error(); }));
  await rejects(() => policy.getPolicy({ policyId: "synthetic-policy", revision: 1 }), "TRANSACTION_CLOSED");
});
test("unawaited handle operations prevent commit", async () => {
  const c = await fixture(); let escaped;
  await rejects(() => repo.withRuleTransaction(c, expected(null), async tx => {
    escaped = tx.getPolicy({ policyId: "synthetic-policy", revision: 1 });
  }), "TRANSACTION_CLOSED");
  await escaped.catch(() => {});
});
test("concurrent bootstrap has exactly one winner and one version conflict", async () => {
  const c = await fixture();
  const result = await Promise.allSettled([bootstrap(c), bootstrap(c)]);
  assert.equal(result.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(result.find(r => r.status === "rejected").reason.code, "VERSION_CONFLICT");
});
test("concurrent activation creates exactly one incident and transition", async () => {
  const c = await fixture(), s = await bootstrap(c);
  const result = await Promise.allSettled(["x", "y"].map(suffix =>
    repo.withRuleTransaction(c, expected(0), tx => tx.writeAtomically(activation(c, s, 100, suffix)))));
  assert.equal(result.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(await count(c, "sensor_incidents"), 1);
  assert.equal(await count(c, "sensor_incident_transitions"), 1);
});
test("concurrent acknowledge/false-alarm actions have only one winner", async () => {
  const c = await fixture(), s = await active(c);
  const result = await Promise.allSettled(["Acknowledged", "False alarm"].map((to, n) =>
    repo.withRuleTransaction(c, expected(1, 1), tx =>
      tx.writeAtomically(action(c, s, to, 110, `competing-${n}`)))));
  assert.equal(result.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(await count(c, "sensor_incident_transitions"), 2);
});
test("stable advisory lock blocks same K and independent K proceeds", async () => {
  const c = await fixture(), other = await fixture();
  assert.equal(alarmRuleLockKey(c), alarmRuleLockKey(clone(c)));
  assert.notEqual(alarmRuleLockKey(c), alarmRuleLockKey({ ...c, environment: "production" }));
  const blocker = await pool.connect();
  try {
    await blocker.query("BEGIN");
    await blocker.query("SELECT pg_advisory_xact_lock($1::bigint)", [alarmRuleLockKey(c)]);
    const waiting = repo.withRuleTransaction(c, expected(null), async () => "blocked");
    await bootstrap(other);
    await rejects(() => waiting, "STORAGE_UNAVAILABLE");
  } finally { await blocker.query("ROLLBACK"); blocker.release(); }
});
test("same-K callback ordering is serialized until the first transaction completes", async () => {
  const c = await fixture(); let enter, unlock;
  const entered = new Promise(r => { enter = r; });
  const barrier = new Promise(r => { unlock = r; });
  const first = repo.withRuleTransaction(c, expected(null), async () => { enter(); await barrier; });
  await entered;
  let secondEntered = false;
  const second = repo.withRuleTransaction(c, expected(null), async () => { secondEntered = true; });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(secondEntered, false);
  unlock(); await Promise.all([first, second]); assert.equal(secondEntered, true);
});
test("corrupt policy JSON is invalid storage, not absence", async () => {
  const c = await fixture();
  await pool.query(`UPDATE public.alarm_policies SET configuration='{}' WHERE ${where}`, sameScope(c))
    .then(() => assert.fail("Approved update must be protected"), e => assert.equal(e.code, "23514"));
  const d = await fixture(false);
  await assert.rejects(pool.query(`UPDATE public.alarm_policies SET configuration='{\"trip\":\"bad\"}' WHERE ${where}`,
    sameScope(d)), error => error.code === "23514");
  const corrupted = new PostgresAlarmRepository(corruptAlarmReads(writerPool, rows =>
    rows.map(row => "configuration" in row ? { ...row, configuration: { trip: "bad" } } : row)), options);
  await rejects(() => corrupted.getPolicy(d, { policyId: "synthetic-policy", revision: 1 }), "INVALID_STORAGE_DATA");
});
test("corrupt retired-ID state fails before callback without becoming missing", async () => {
  const c = await fixture(); await bootstrap(c);
  await assert.rejects(pool.query(`UPDATE public.alarm_rule_states SET retired_policy_ids=ARRAY['synthetic-policy'] WHERE ${where}`,
    sameScope(c)), error => error.code === "23514");
  const corrupted = new PostgresAlarmRepository(corruptAlarmReads(writerPool, rows =>
    rows.map(row => "s_retired_policy_ids" in row ? { ...row, s_retired_policy_ids: ["synthetic-policy"] } : row)), options);
  let entered = false;
  await rejects(() => corrupted.withRuleTransaction(c, expected(0), async () => { entered = true; }), "INVALID_STORAGE_DATA");
  assert.equal(entered, false);
});
test("history not matching the incident snapshot is invalid storage", async () => {
  const c = await fixture(); await active(c);
  await pool.query(`INSERT INTO public.sensor_incident_transitions
    SELECT schema_version,environment,pool_scope,device_id,rule_key,'synthetic-extra-history',
      incident_id,2,'Active','Resolved',100,NULL,NULL,'Synthetic inconsistent history',
      'synthetic-observation',100,NULL,NULL
    FROM public.sensor_incident_transitions WHERE ${where}`, sameScope(c));
  await rejects(() => repo.withRuleTransaction(c, expected(1, 1), async () => {}), "INVALID_STORAGE_DATA");
});
test("database CAS zero-row result rolls back incident and transition inserts", async () => {
  const c = await fixture(); c.ruleKey = "synthetic-force-cas";
  // Seed same policy under this distinct rule without changing any operational data.
  await pool.query(`INSERT INTO public.alarm_policies SELECT schema_version,environment,pool_scope,device_id,
    $5,policy_id,revision,row_version,created_at_ms,created_actor,approval_state,configuration,
    calibration_snapshot,approval_actor,approved_at_ms,approval_reference,approval_content_digest
    FROM public.alarm_policies WHERE ${where}`, [...sameScope({ ...c, ruleKey: "synthetic-rule" }), c.ruleKey]);
  const s = await bootstrap(c);
  await pool.query(`CREATE FUNCTION public.synthetic_skip_cas() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.rule_key='synthetic-force-cas' THEN RETURN NULL; END IF; RETURN NEW; END $$;
    CREATE TRIGGER synthetic_skip_cas BEFORE UPDATE ON public.alarm_rule_states
      FOR EACH ROW EXECUTE FUNCTION public.synthetic_skip_cas()`);
  try {
    await rejects(() => repo.withRuleTransaction(c, expected(0), tx => tx.writeAtomically(activation(c, s))), "VERSION_CONFLICT");
    assert.equal(await count(c, "sensor_incidents"), 0);
    assert.equal(await count(c, "sensor_incident_transitions"), 0);
  } finally {
    await pool.query("DROP TRIGGER synthetic_skip_cas ON public.alarm_rule_states; DROP FUNCTION public.synthetic_skip_cas()");
  }
});
test("constraint failure after new incident insert leaves no orphan record", async () => {
  const c = await fixture(), s = await active(c), closed = action(c, s, "False alarm");
  await repo.withRuleTransaction(c, expected(1, 1), tx => tx.writeAtomically(closed));
  const next = activation(c, closed.state, 200, "new");
  next.transition.id = "synthetic-transition-a"; // Existing committed primary key.
  await rejects(() => repo.withRuleTransaction(c, expected(2, 2), tx => tx.writeAtomically(next)), "VERSION_CONFLICT");
  assert.equal(await repo.getIncident(c, "synthetic-incident-new"), null);
  assert.equal((await readState(c)).latestIncident.incident.status, "False alarm");
});
test("delayed recovery cannot precede acknowledgment", async () => {
  const c = await fixture(), s = await active(c), ack = action(c, s);
  await repo.withRuleTransaction(c, expected(1, 1), tx => tx.writeAtomically(ack));
  const late = action(c, ack.state, "Resolved", 105, "late");
  late.transition.actor = null; late.transition.idempotency = null;
  late.transition.transition.actorId = null;
  late.transition.transition.observationId = "synthetic-delayed-recovery";
  late.state.state = { ...ack.state.state, lastSequence: 1, lastObservedAt: 105,
    breachSince: null, breachSamples: 0, recoverySince: 105, recoverySamples: 1,
    condition: "recovered" };
  await rejects(() => repo.withRuleTransaction(c, expected(2, 2), tx => tx.writeAtomically(late)), "INVALID_STORAGE_DATA");
  assert.equal(await count(c, "sensor_incident_transitions"), 2);
});
test("policy rollback/replacement without exact retired lineage is rejected", async () => {
  const c = await fixture(), s = await bootstrap(c);
  const changed = { ...clone(s), rowVersion: 1, state: { ...s.state, policyId: "replacement" } };
  await rejects(() => repo.withRuleTransaction(c, expected(0), tx => tx.writeAtomically({
    kind: "state-only", state: changed, incident: null, transition: null,
  })), "INVALID_STORAGE_DATA");
});
test("draft creation uses an explicit trusted verifier and server provenance/time", async () => {
  const c = await fixture(false), p = draft(c); p.policyId = "synthetic-new-draft";
  await rejects(() => repo.withPolicyTransaction(c, tx => tx.insertDraft(p, actor)), "APPROVAL_DENIED");
  const trusted = new PostgresAlarmRepository(writerPool, { ...options,
    verifyActor: async candidate => candidate === actor });
  await trusted.withPolicyTransaction(c, tx => tx.insertDraft(p, actor));
  const stored = await repo.getPolicy(c, { policyId: p.policyId, revision: 1 });
  assert.equal(stored.createdAt, 50);
  assert.deepEqual(stored.createdActor, snapshot);
});
test("approval stays denied even with role claims or malformed positive authorizer", async () => {
  const c = await fixture(false); let consulted = false;
  const store = new PostgresAlarmRepository(writerPool, { ...options, verifyActor: async () => true,
    approvalAuthorizer: async () => { consulted = true; return { allowed: true }; } });
  await rejects(() => store.withPolicyTransaction(c, tx => tx.approveDraft(
    { policyId: "synthetic-policy", revision: 1 }, { actor, expectedRowVersion: 1,
      approvalReference: "synthetic-reference", reviewedContentDigest: "a".repeat(64) })), "APPROVAL_DENIED");
  assert.equal(consulted, true);
  assert.equal((await repo.getPolicy(c, { policyId: "synthetic-policy", revision: 1 })).approvalState, "Draft");
});
test("BIGINT maximum survives actual driver strings", async () => {
  const c = await fixture(false), d = draft(c); d.policyId = "synthetic-max"; d.revision = Number.MAX_SAFE_INTEGER;
  const store = new PostgresAlarmRepository(writerPool, { ...options, verifyActor: async () => true });
  await store.withPolicyTransaction(c, tx => tx.insertDraft(d, actor));
  assert.equal((await repo.getPolicy(c, d)).revision, Number.MAX_SAFE_INTEGER);
});
test("incident pagination is scoped, deterministic and preserves every record", async () => {
  const c = await fixture(), s = await active(c), closed = action(c, s, "False alarm");
  await repo.withRuleTransaction(c, expected(1, 1), tx => tx.writeAtomically(closed));
  const next = activation(c, closed.state, 200, "next");
  await repo.withRuleTransaction(c, expected(2, 2), tx => tx.writeAtomically(next));
  const page = await repo.listIncidents(c, { limit: 1, cursor: null });
  assert.equal(page.records[0].incident.id, "synthetic-incident-next");
  const rest = await repo.listIncidents(c, { limit: 1, cursor: page.nextCursor });
  assert.equal(rest.records[0].incident.id, "synthetic-incident-a");
  assert.equal(rest.nextCursor, null);
});
test("new repository instance restores exact stored counters and lifecycle state", async () => {
  const c = await fixture(), s = await active(c), ack = action(c, s);
  await repo.withRuleTransaction(c, expected(1, 1), tx => tx.writeAtomically(ack));
  const freshPool = new pg.Pool({ host: socket, port: 5432, database: "postgres", user: alarmTestRoles.writer, max: 1 });
  try {
    const restarted = new PostgresAlarmRepository(freshPool, options);
    const restored = await restarted.withRuleTransaction(c, expected(2, 2), async tx => (await tx.loadState()).state);
    assert.deepEqual(restored, ack.state);
  } finally { await freshPool.end(); }
});
test("commit transport ambiguity is reported explicitly, never retried", async () => {
  const c = await fixture(); let commits = 0;
  const wrapped = { connect: async () => {
    const client = await writerPool.connect();
    return { release: flag => client.release(flag), query: async (sql, args) => {
      const result = await client.query(sql, args);
      if (sql === "COMMIT") { commits++; throw new Error("synthetic lost reply"); }
      return result;
    } };
  } };
  const store = new PostgresAlarmRepository(wrapped, options);
  await rejects(() => bootstrap(c, store), "COMMIT_OUTCOME_UNKNOWN");
  assert.equal(commits, 1); assert.equal((await readState(c)).rowVersion, 0);
});
test("callback deadline rolls back and late handle use is closed", async () => {
  const c = await fixture(); let handle, unblock;
  const barrier = new Promise(r => { unblock = r; });
  const store = new PostgresAlarmRepository(writerPool, { ...options, limits: { ...limits, operationMs: 25 } });
  await rejects(() => store.withRuleTransaction(c, expected(null), async tx => { handle = tx; await barrier; }), "STORAGE_UNAVAILABLE");
  unblock(); await rejects(() => handle.loadState(), "TRANSACTION_CLOSED");
});
test("approved-policy and append-only transition triggers operate in the isolated database", async () => {
  const c = await fixture(); await active(c);
  for (const sql of [
    `UPDATE public.alarm_policies SET row_version=row_version+1 WHERE ${where}`,
    `DELETE FROM public.sensor_incident_transitions WHERE ${where}`,
    `UPDATE public.sensor_incident_transitions SET reason='Synthetic mutation' WHERE ${where}`,
  ]) await assert.rejects(pool.query(sql, sameScope(c)), error => error.code === "23514");
});
test("storage adapter never enables monitoring", () => {
  const status = disabledMonitoringStatus();
  assert.equal(status.engineState, "disabled");
  assert.equal(status.assessment, "Unknown");
  assert.equal(status.evaluatedAt, null);
  assert.equal(new AlarmPostgresUnavailable().message.includes("synthetic"), false);
});

test("all six lifecycle edges persist through the adapter with complete history", async () => {
  const observed = new Set();
  for (const acknowledged of [false, true]) {
    for (const destination of ["Resolved", "False alarm"]) {
      const c = await fixture(); let s = await active(c);
      observed.add("initial->Active");
      if (acknowledged) {
        const ack = action(c, s);
        await repo.withRuleTransaction(c, expected(s.rowVersion, 1), tx => tx.writeAtomically(ack));
        s = ack.state; observed.add("Active->Acknowledged");
      }
      const close = action(c, s, destination, 200, "synthetic-close");
      if (destination === "Resolved") {
        close.transition.actor = null; close.transition.idempotency = null;
        close.transition.transition.actorId = null;
        close.transition.transition.observationId = "synthetic-recovery";
        close.state.state = { ...s.state, lastSequence: s.state.lastSequence + 1,
          lastObservedAt: 200, breachSince: null, breachSamples: 0,
          recoverySince: 200, recoverySamples: 1, condition: "recovered" };
      }
      await repo.withRuleTransaction(c, expected(s.rowVersion, s.latestIncident.incident.version),
        tx => tx.writeAtomically(close));
      const restored = await readState(c);
      assert.deepEqual(restored, close.state);
      observed.add(`${s.latestIncident.incident.status}->${destination}`);
      assert.equal(await count(c, "sensor_incident_transitions"), acknowledged ? 3 : 2);
    }
  }
  assert.deepEqual([...observed].sort(), ["initial->Active", "Active->Acknowledged",
    "Active->Resolved", "Active->False alarm", "Acknowledged->Resolved", "Acknowledged->False alarm"].sort());
});

test("duplicate observation cursor cannot accumulate persistence samples", async () => {
  const c = await fixture(), s = await active(c);
  const state = clone(s); state.rowVersion++; state.state.breachSamples++;
  await rejects(() => repo.withRuleTransaction(c, expected(1, 1), tx =>
    tx.writeAtomically({ kind: "state-only", state, incident: null, transition: null })), "INVALID_STORAGE_DATA");
  assert.equal((await readState(c)).state.breachSamples, 1);
});

test("valid retired-ID replacement persists; returning to retired ID is rejected", async () => {
  const c = await fixture(false), s = await bootstrap(c);
  const store = new PostgresAlarmRepository(writerPool, { ...options, verifyActor: async () => true });
  const replacement = { ...draft(c), policyId: "synthetic-replacement" };
  await store.withPolicyTransaction(c, tx => tx.insertDraft(replacement, actor));
  const state = { ...clone(s), rowVersion: 1, state: { ...s.state,
    policyId: replacement.policyId, retiredPolicyIds: ["synthetic-policy"] } };
  await repo.withRuleTransaction(c, expected(0), tx => tx.writeAtomically({
    kind: "state-only", state, incident: null, transition: null,
  }));
  assert.deepEqual((await readState(c)).state.retiredPolicyIds, ["synthetic-policy"]);
  const back = { ...clone(state), rowVersion: 2, state: { ...state.state,
    policyId: "synthetic-policy", retiredPolicyIds: ["synthetic-replacement"] } };
  await rejects(() => repo.withRuleTransaction(c, expected(1), tx => tx.writeAtomically({
    kind: "state-only", state: back, incident: null, transition: null,
  })), "INVALID_STORAGE_DATA");
});

test("same-policy revision rollback is rejected without rewriting saved state", async () => {
  const c = await fixture(false), s = await bootstrap(c);
  const store = new PostgresAlarmRepository(writerPool, { ...options, verifyActor: async () => true });
  await store.withPolicyTransaction(c, tx => tx.insertDraft({ ...draft(c), revision: 2 }, actor));
  const next = { ...clone(s), rowVersion: 1, state: { ...s.state, policyRevision: 2 } };
  await repo.withRuleTransaction(c, expected(0), tx => tx.writeAtomically({
    kind: "state-only", state: next, incident: null, transition: null,
  }));
  await rejects(() => repo.withRuleTransaction(c, expected(1), tx => tx.writeAtomically({
    kind: "state-only", state: { ...s, rowVersion: 2 }, incident: null, transition: null,
  })), "INVALID_STORAGE_DATA");
  assert.equal((await readState(c)).state.policyRevision, 2);
});

test("transition pagination remains scoped to the requested incident", async () => {
  const c = await fixture(), s = await active(c);
  const close = action(c, s, "False alarm");
  await repo.withRuleTransaction(c, expected(1, 1), tx => tx.writeAtomically(close));
  const first = await repo.listTransitions(c, s.latestIncidentId, { limit: 1, cursor: null });
  const second = await repo.listTransitions(c, s.latestIncidentId, { limit: 1, cursor: first.nextCursor });
  assert.equal(first.records[0].resultingVersion, 2);
  assert.equal(second.records[0].resultingVersion, 1);
  assert.equal(second.nextCursor, null);
  await rejects(() => repo.listTransitions({ ...c, ruleKey: "other" }, s.latestIncidentId,
    { limit: 1, cursor: first.nextCursor }), "NOT_FOUND");
});

test("a conservative Unknown reset discards evidence without advancing a cursor", async () => {
  const c = await fixture(), s = await active(c);
  const state = { ...clone(s), rowVersion: 2, updatedAt: 101, state: { ...s.state,
    breachSince: null, breachSamples: 0, recoverySince: null, recoverySamples: 0, condition: "unknown" } };
  await repo.withRuleTransaction(c, expected(1, 1), tx =>
    tx.writeAtomically({ kind: "state-only", state, incident: null, transition: null }));
  assert.equal((await readState(c)).state.condition, "unknown");
  assert.equal((await repo.getIncident(c, s.latestIncidentId)).incident.status, "Active");
});

test("expected existence and lifecycle version conflicts never invoke callbacks", async () => {
  const c = await fixture(); let entered = 0;
  await rejects(() => repo.withRuleTransaction(c, expected(0), async () => { entered++; }), "VERSION_CONFLICT");
  await active(c);
  await rejects(() => repo.withRuleTransaction(c, expected(null), async () => { entered++; }), "VERSION_CONFLICT");
  await rejects(() => repo.withRuleTransaction(c, expected(1, 2), async () => { entered++; }), "VERSION_CONFLICT");
  assert.equal(entered, 0);
});

test("matching fingerprint reuse also cannot append a second action through the generic method", async () => {
  const c = await fixture(), s = await active(c), ack = action(c, s);
  await repo.withRuleTransaction(c, expected(1, 1), tx => tx.writeAtomically(ack));
  const again = action(c, ack.state, "False alarm", 120, "synthetic-key");
  await rejects(() => repo.withRuleTransaction(c, expected(2, 2), tx => tx.writeAtomically(again)), "VERSION_CONFLICT");
  assert.equal(await count(c, "sensor_incident_transitions"), 2);
});

test("write candidates cannot replace the incident during an ordinary update", async () => {
  const c = await fixture(), s = await active(c);
  const incident = clone(s.latestIncident);
  incident.incident.id = "synthetic-impostor";
  const state = { ...clone(s), rowVersion: 2, latestIncidentId: incident.incident.id, latestIncident: incident };
  await rejects(() => repo.withRuleTransaction(c, expected(1, 1), tx =>
    tx.writeAtomically({ kind: "incident-update", state, incident, transition: null })), "INVALID_STORAGE_DATA");
  assert.equal(await repo.getIncident(c, "synthetic-impostor"), null);
});

// Exercise actual repository boundaries, not a second implementation of validation.
for (const identity of ["replacement", "revision"]) {
  for (const condition of ["breach", "recovered"]) {
    test(`${identity} discards populated ${condition} evidence before accepting fresh samples`, async () => {
      const c = await fixture(); let s = await active(c);
      const incident = clone(s.latestIncident);
      incident.updatedAt = incident.incident.lastEventAt = 105;
      s = { ...clone(s), rowVersion: 2, updatedAt: 105, latestIncident: incident,
        state: { ...s.state, lastSequence: 1, lastObservedAt: 105, condition,
          breachSince: condition === "breach" ? 100 : null,
          breachSamples: condition === "breach" ? 2 : 0,
          recoverySince: condition === "recovered" ? 100 : null,
          recoverySamples: condition === "recovered" ? 2 : 0 } };
      await repo.withRuleTransaction(c, expected(1, 1), tx =>
        tx.writeAtomically({ kind: "incident-update", state: s, incident, transition: null }));
      const policy = clone(await repo.getPolicy(c, { policyId: "synthetic-policy", revision: 1 }));
      if (identity === "replacement") policy.policyId = "synthetic-replacement";
      else policy.revision = 2;
      // Historical synthetic approval seed only; runtime approval remains denied.
      const row = encodePolicyRow(policy, c);
      assert.equal(row.ok, true);
      await pool.query(`INSERT INTO public.alarm_policies(${POLICY_COLUMNS.join(",")})
        VALUES(${POLICY_COLUMNS.map((_, i) => `$${i + 1}`).join(",")})`,
      POLICY_COLUMNS.map(k => row.value[k]));
      const changed = clone(s);
      changed.rowVersion++;
      changed.state.policyId = policy.policyId;
      changed.state.policyRevision = policy.revision;
      changed.state.retiredPolicyIds = identity === "replacement" ? ["synthetic-policy"] : [];
      const write = state => repo.withRuleTransaction(c, expected(2, 1), tx =>
        tx.writeAtomically({ kind: "incident-update", state,
          incident: state.latestIncident, transition: null }));
      await rejects(() => write(changed), "INVALID_STORAGE_DATA");
      const fresh = clone(changed);
      fresh.updatedAt = fresh.latestIncident.updatedAt = fresh.latestIncident.incident.lastEventAt = 110;
      fresh.state.lastSequence++;
      fresh.state.lastObservedAt = 110;
      // A new cursor or a reset count alone must not legitimize inherited evidence.
      await rejects(() => write(fresh), "INVALID_STORAGE_DATA");
      const oldWindow = clone(fresh);
      oldWindow.state[condition === "breach" ? "breachSamples" : "recoverySamples"] = 1;
      await rejects(() => write(oldWindow), "INVALID_STORAGE_DATA");
      assert.deepEqual(await readState(c), s);
      assert.equal(await count(c, "sensor_incident_transitions"), 1);
      fresh.state[condition === "breach" ? "breachSince" : "recoverySince"] = 110;
      fresh.state[condition === "breach" ? "breachSamples" : "recoverySamples"] = 1;
      await write(fresh);
      const loaded = await readState(c);
      assert.deepEqual(loaded, fresh);
      assert.equal(loaded.latestIncident.incident.policyId, "synthetic-policy");
      assert.equal(loaded.latestIncident.incident.policyRevision, 1);
      assert.equal(loaded.latestIncident.incident.status, "Active");
      assert.equal(await count(c, "sensor_incident_transitions"), 1);
    });
  }
  test(`${identity} allows an explicit Unknown reset without inventing an observation`, async () => {
    const c = await fixture(), s = await active(c);
    const policy = clone(await repo.getPolicy(c, { policyId: "synthetic-policy", revision: 1 }));
    if (identity === "replacement") policy.policyId = "synthetic-replacement";
    else policy.revision = 2;
    const row = encodePolicyRow(policy, c);
    assert.equal(row.ok, true);
    await pool.query(`INSERT INTO public.alarm_policies(${POLICY_COLUMNS.join(",")})
      VALUES(${POLICY_COLUMNS.map((_, i) => `$${i + 1}`).join(",")})`,
    POLICY_COLUMNS.map(k => row.value[k]));
    const state = { ...clone(s), rowVersion: 2, state: { ...s.state,
      policyId: policy.policyId, policyRevision: policy.revision,
      retiredPolicyIds: identity === "replacement" ? ["synthetic-policy"] : [],
      condition: "unknown", breachSince: null, breachSamples: 0,
      recoverySince: null, recoverySamples: 0 } };
    await repo.withRuleTransaction(c, expected(1, 1), tx =>
      tx.writeAtomically({ kind: "state-only", state, incident: null, transition: null }));
    assert.deepEqual(await readState(c), state);
    assert.deepEqual((await readState(c)).latestIncident, s.latestIncident);
  });
}

test("ordinary event advance requires a new cursor and an exactly matching observation time", async () => {
  const c = await fixture(), s = await active(c);
  const build = (sequence, observedAt, eventAt) => {
    const incident = clone(s.latestIncident);
    incident.updatedAt = incident.incident.lastEventAt = eventAt;
    const state = { ...clone(s), rowVersion: 2, updatedAt: 120, latestIncident: incident,
      state: { ...s.state, lastSequence: sequence, lastObservedAt: observedAt } };
    return { kind: "incident-update", state, incident, transition: null };
  };
  for (const change of [
    build(0, 100, 110), // Invented event, unchanged observation metadata.
    build(0, 110, 110), // Timestamp alone cannot substitute for a new cursor.
    build(1, 100, 110), // New cursor cannot substitute for a matching timestamp.
    build(1, 105, 110), // Do not extend an observation-derived watermark.
  ]) {
    await rejects(() => repo.withRuleTransaction(c, expected(1, 1), tx =>
      tx.writeAtomically(change)), "INVALID_STORAGE_DATA");
    assert.deepEqual(await readState(c), s);
  }
  await repo.withRuleTransaction(c, expected(1, 1), tx =>
    tx.writeAtomically(build(1, 110, 110)));
  assert.equal((await readState(c)).latestIncident.incident.lastEventAt, 110);
  assert.equal(await count(c, "sensor_incident_transitions"), 1);
});

test("ordinary updates preserve equal-time observations and storage-only timestamp refreshes", async () => {
  const c = await fixture(), s = await active(c), incident = clone(s.latestIncident);
  incident.updatedAt = 101;
  const state = { ...clone(s), rowVersion: 2, updatedAt: 101, latestIncident: incident };
  await repo.withRuleTransaction(c, expected(1, 1), tx =>
    tx.writeAtomically({ kind: "incident-update", state, incident, transition: null }));
  const next = { ...clone(state), rowVersion: 3,
    state: { ...state.state, lastSequence: 1, breachSamples: 2 } };
  await repo.withRuleTransaction(c, expected(2, 1), tx =>
    tx.writeAtomically({ kind: "incident-update", state: next, incident, transition: null }));
  assert.deepEqual(await readState(c), next);
  assert.equal(await count(c, "sensor_incident_transitions"), 1);
});

test("runtime limits reject incomplete or unsafe configurations before acquiring a connection", () => {
  let connections = 0, getters = 0;
  const neverConnect = { connect: async () => { connections++; throw new Error("Must not connect"); } };
  const rejectLimits = value => assert.throws(() =>
    new PostgresAlarmRepository(neverConnect, { ...options, limits: value }),
  error => error.code === "INVALID_STORAGE_DATA");
  for (const value of [undefined, null, false, 1, "500", [], {}, Object.create(limits),
    { ...limits, extra: 1 }, { ...limits, [Symbol("extra")]: 1 }]) rejectLimits(value);
  for (const key of Object.keys(limits)) {
    const missing = { ...limits }; delete missing[key]; rejectLimits(missing);
    for (const value of [undefined, null, true, "500", 0, -1, 1.5, NaN, Infinity,
      -Infinity, 2_147_483_648, Number.MAX_SAFE_INTEGER]) rejectLimits({ ...limits, [key]: value });
    const accessor = { ...limits };
    Object.defineProperty(accessor, key, { get() { getters++; throw new Error("Do not invoke"); } });
    rejectLimits(accessor);
  }
  const accessorOptions = { now: options.now };
  Object.defineProperty(accessorOptions, "limits", {
    get() { getters++; throw new Error("Do not invoke"); },
  });
  assert.throws(() => new PostgresAlarmRepository(neverConnect, accessorOptions),
    error => error.code === "INVALID_STORAGE_DATA");
  for (const boundary of [1, 2_147_483_647]) {
    assert.doesNotThrow(() => new PostgresAlarmRepository(neverConnect, {
      ...options, limits: Object.freeze(Object.fromEntries(Object.keys(limits).map(k => [k, boundary]))),
    }));
  }
  assert.equal(getters, 0);
  assert.equal(connections, 0);
});

function actionCommand(s, key = "synthetic-replay-key", type = "acknowledge") {
  return { incidentId: s.latestIncidentId, action: type, reason: "Synthetic authorized response",
    idempotencyKey: key, expected: expected(s.rowVersion, s.latestIncident.incident.version) };
}
function actionStore(extra = {}, driver = writerPool) {
  return new PostgresAlarmRepository(driver, { ...options, now: () => 200,
    authorizeIncidentAction: async () => actor, ...extra });
}
test("action authorization precedes lock and receipt lookup; replay performs no data writes", async () => {
  const c = await fixture(), s = await active(c), events = [];
  const traced = { connect: async () => {
    events.push("connect");
    const client = await writerPool.connect();
    return { release: flag => client.release(flag), query: async (sql, args) => {
      events.push(sql); return client.query(sql, args);
    } };
  } };
  let authorizations = 0, clocks = 0;
  const store = actionStore({
    authorizeIncidentAction: async (scope, request) => {
      events.push("authorize"); authorizations++;
      assert.deepEqual(scope, c);
      assert.ok(Object.isFrozen(request.expected.state));
      return actor;
    },
    now: () => { clocks++; return 200; },
  }, traced);
  const command = actionCommand(s), receipt = await store.executeIncidentAction(c, command);
  assert.equal(events[0], "authorize");
  const lock = events.findIndex(e => e.includes("pg_advisory_xact_lock"));
  const lookup = events.findIndex(e => e.includes("idempotency_key=$6"));
  const state = events.findIndex(e => e.includes("FOR UPDATE OF s"));
  assert.ok(lock >= 0 && lookup > lock && state > lookup);
  assert.equal(receipt.transition.to, "Acknowledged");
  assert.equal(receipt.actor.subject, actor.subject);
  assert.ok(Object.isFrozen(receipt.transition));
  events.length = 0;
  assert.deepEqual(await store.executeIncidentAction(c, command), receipt);
  assert.equal(authorizations, 2); assert.equal(clocks, 1);
  assert.equal(events[0], "authorize");
  assert.equal(events.some(e => /\b(?:INSERT INTO|UPDATE public|DELETE FROM)\b/.test(e)), false);
  assert.equal(events.some(e => e.includes("FOR UPDATE OF s")), false);
  assert.equal(await count(c, "sensor_incident_transitions"), 2);
});
test("concurrent identical actions return one committed receipt and one transition", async () => {
  const c = await fixture(), s = await active(c), command = actionCommand(s), store = actionStore();
  const receipts = await Promise.all(Array.from({ length: 8 }, () => store.executeIncidentAction(c, command)));
  for (const receipt of receipts) assert.deepEqual(receipt, receipts[0]);
  assert.equal(await count(c, "sensor_incident_transitions"), 2);
  const loaded = await readState(c);
  assert.equal(loaded.rowVersion, 2);
  assert.equal(loaded.latestIncident.incident.version, 2);
});
test("canonical fingerprints ignore property order, but bind action, exact reason and expected versions", async () => {
  const c = await fixture(), s = await active(c), command = actionCommand(s), store = actionStore();
  const receipt = await store.executeIncidentAction(c, command);
  const reordered = { expected: { incidentVersion: 1, state: { rowVersion: 1, kind: "existing" } },
    reason: command.reason, action: command.action, incidentId: command.incidentId,
    idempotencyKey: command.idempotencyKey };
  assert.deepEqual(await store.executeIncidentAction(c, reordered), receipt);
  for (const changed of [
    { ...command, action: "false-alarm" },
    { ...command, reason: "Different synthetic response" },
    { ...command, expected: expected(2, 1) },
    { ...command, expected: expected(1, 2) },
  ]) await rejects(() => store.executeIncidentAction(c, changed), "IDEMPOTENCY_CONFLICT");
  assert.equal(await count(c, "sensor_incident_transitions"), 2);
});
test("fingerprints bind every trusted actor identity field and role, never a client actor", async () => {
  const c = await fixture(), s = await active(c), command = actionCommand(s);
  await actionStore().executeIncidentAction(c, command);
  for (const changed of [
    { issuer: "https://other-synthetic.invalid" }, { subject: "other-synthetic-subject" },
    { internalUserId: "other-synthetic-user" }, { role: "other-synthetic-role" },
  ]) {
    const store = actionStore({ authorizeIncidentAction: async () => ({ ...actor, ...changed }) });
    await rejects(() => store.executeIncidentAction(c, command), "IDEMPOTENCY_CONFLICT");
  }
  const store = actionStore();
  for (const spoof of [{ actor }, { actorId: "forged" }, { subject: "forged" },
    { at: 500 }, { transitionId: "forged" }, { requestFingerprint: "a".repeat(64) }])
    await rejects(() => store.executeIncidentAction(c, { ...command, ...spoof }), "INVALID_STORAGE_DATA");
  assert.equal(await count(c, "sensor_incident_transitions"), 2);
});
test("receipt replay survives closure and a different latest incident without returning new state", async () => {
  const c = await fixture(), s = await active(c), store = actionStore();
  const command = actionCommand(s), receipt = await store.executeIncidentAction(c, command);
  const acknowledged = await readState(c), close = action(c, acknowledged, "False alarm", 210, "later-close");
  await repo.withRuleTransaction(c, expected(2, 2), tx => tx.writeAtomically(close));
  const next = activation(c, close.state, 220, "later-incident");
  await repo.withRuleTransaction(c, expected(3, 3), tx => tx.writeAtomically(next));
  assert.deepEqual(await store.executeIncidentAction(c, command), receipt);
  assert.notEqual((await readState(c)).latestIncidentId, receipt.transition.incidentId);
  assert.equal(receipt.transition.to, "Acknowledged");
  assert.equal(receipt.resultingVersion, 2);
  assert.equal(await count(c, "sensor_incident_transitions"), 4);
});
test("revoked access, missing authorizer and failed identity verification never open a connection", async () => {
  const c = await fixture(), s = await active(c), command = actionCommand(s);
  let allowed = true, connections = 0;
  const driver = { connect: async () => { connections++; return writerPool.connect(); } };
  const store = actionStore({ authorizeIncidentAction: async () => allowed ? actor : null }, driver);
  await store.executeIncidentAction(c, command);
  allowed = false; connections = 0;
  await rejects(() => store.executeIncidentAction(c, command), "ACTION_DENIED");
  for (const authorization of [undefined, async () => false, async () => true,
    async () => ({ ...actor, environment: "production" }),
    async () => ({ ...actor, issuer: "https://user:fake@synthetic.invalid" })]) {
    await rejects(() => actionStore({ authorizeIncidentAction: authorization }, driver)
      .executeIncidentAction(c, command), "ACTION_DENIED");
  }
  await rejects(() => actionStore({ authorizeIncidentAction: async () => {
    throw new Error("Synthetic identity-provider detail must not escape");
  } }, driver).executeIncidentAction(c, command), "ACTION_AUTH_UNAVAILABLE");
  assert.equal(connections, 0);
  assert.equal(await count(c, "sensor_incident_transitions"), 2);
});
test("lost COMMIT response can be retried with the exact request and returns its original receipt", async () => {
  const c = await fixture(), s = await active(c), command = actionCommand(s);
  let commits = 0, clocks = 0;
  const driver = { connect: async () => {
    const client = await writerPool.connect();
    return { release: flag => client.release(flag), query: async (sql, args) => {
      const result = await client.query(sql, args);
      if (sql === "COMMIT" && ++commits === 1) throw new Error("Synthetic lost COMMIT reply");
      return result;
    } };
  } };
  const store = actionStore({ now: () => { clocks++; return 200; } }, driver);
  await rejects(() => store.executeIncidentAction(c, command), "COMMIT_OUTCOME_UNKNOWN");
  assert.equal(commits, 1); assert.equal(clocks, 1);
  const committed = (await repo.listTransitions(c, s.latestIncidentId, { limit: 10, cursor: null }))
    .records.find(record => record.idempotency?.key === command.idempotencyKey);
  assert.ok(committed);
  assert.equal(committed.transition.to, "Acknowledged");
  assert.deepEqual(await store.executeIncidentAction(c, command), committed);
  assert.equal(clocks, 1);
  assert.equal(await count(c, "sensor_incident_transitions"), 2);
});
test("receipt, incident and state roll back together; an uncommitted key may safely retry", async () => {
  const c = await fixture(), s = await active(c), command = actionCommand(s);
  const driver = { connect: async () => {
    const client = await writerPool.connect();
    return { release: flag => client.release(flag), query: async (sql, args) => {
      const result = await client.query(sql, args);
      if (sql.startsWith("INSERT INTO public.sensor_incident_transitions"))
        throw { code: "23514" }; // Fail after the receipt insert, before state update.
      return result;
    } };
  } };
  await rejects(() => actionStore({}, driver).executeIncidentAction(c, command), "INVALID_STORAGE_DATA");
  assert.deepEqual(await readState(c), s);
  assert.equal(await count(c, "sensor_incident_transitions"), 1);
  assert.equal(await repo.withRuleTransaction(c, expected(1, 1),
    tx => tx.findActionTransition(command.incidentId, command.idempotencyKey)), null);
  await actionStore().executeIncidentAction(c, command);
  assert.equal(await count(c, "sensor_incident_transitions"), 2);
});
test("uncommitted keys retain strict expected-version and lifecycle checks", async () => {
  const c = await fixture(), s = await active(c), command = actionCommand(s), store = actionStore();
  await rejects(() => store.executeIncidentAction(c, { ...command, expected: expected(0, 1) }), "VERSION_CONFLICT");
  await rejects(() => store.executeIncidentAction(c, { ...command, expected: expected(1, 2) }), "VERSION_CONFLICT");
  await store.executeIncidentAction(c, command);
  const acknowledged = await readState(c);
  await rejects(() => store.executeIncidentAction(c, actionCommand(acknowledged, "different-ack-key")), "ACTION_CONFLICT");
  await actionStore({ now: () => 210 }).executeIncidentAction(c,
    actionCommand(acknowledged, "false-alarm-key", "false-alarm"));
  const closed = await readState(c);
  await rejects(() => actionStore({ now: () => 220 }).executeIncidentAction(c,
    actionCommand(closed, "closed-key", "false-alarm")), "ACTION_CONFLICT");
  assert.equal(await count(c, "sensor_incident_transitions"), 3);
});
test("concurrent changed fingerprints cannot both claim a scoped key", async () => {
  const c = await fixture(), s = await active(c), command = actionCommand(s), store = actionStore();
  const results = await Promise.allSettled([
    store.executeIncidentAction(c, command),
    store.executeIncidentAction(c, { ...command, action: "false-alarm" }),
  ]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(results.find(r => r.status === "rejected").reason.code, "IDEMPOTENCY_CONFLICT");
  assert.equal(await count(c, "sensor_incident_transitions"), 2);
});
test("receipt keys are isolated by full rule context and incident identity", async () => {
  const c = await fixture(), s = await active(c), command = actionCommand(s), store = actionStore();
  const receipt = await store.executeIncidentAction(c, command);
  for (const context of [{ ...c, ruleKey: "different-rule" },
    { ...c, deviceId: "different-device" }, { ...c, environment: "production" }]) {
    const scoped = actionStore({ authorizeIncidentAction: async () =>
      ({ ...actor, environment: context.environment }) });
    await rejects(() => scoped.executeIncidentAction(context, command), "VERSION_CONFLICT");
  }
  const acknowledged = await readState(c);
  await rejects(() => store.executeIncidentAction(c, {
    ...actionCommand(acknowledged), incidentId: "different-incident",
  }), "NOT_FOUND");
  assert.deepEqual(await store.executeIncidentAction(c, command), receipt);
  assert.equal(await count(c, "sensor_incident_transitions"), 2);
});

registerSensorIncidentApiTests({ pool: writerPool, repo, fixture, active, activation, options, count, readState });
registerAlarmSecurityTests({ pool, readerPool, writerPool, repo, fixture, active, options });
registerSyntheticSensorFlowTests({ pool, writerPool, repo, fixture, bootstrap, readState, options, count });
