/** Registered only by the validated disposable runner; no operational target. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PostgresAlarmRepository } from "../src/repositories/alarms/postgres-alarm-repository.ts";
import { POLICY_COLUMNS, TRANSITION_COLUMNS } from "../src/repositories/alarms/postgres-types.ts";
import { alarmTestRoles, poolDevicesFixtureSql } from "./alarm-postgres-test-schema.mjs";

/** Fault injection changes decoded driver results only, never stored records. */
export function corruptAlarmReads(driver, mutate) {
  return { connect: async () => {
    const client = await driver.connect();
    return { release: destroy => client.release(destroy), query: async (sql, values) => {
      const result = await client.query(sql, values);
      return { ...result, rows: mutate(result.rows) };
    } };
  } };
}
const keys = c => [c.environment, c.poolScope, c.deviceId, c.ruleKey];
const where = "environment=$1 AND pool_scope=$2 AND device_id=$3 AND rule_key=$4";
const rejectsSql = (operation, code = "42501") => assert.rejects(operation, e => e.code === code);
async function insert(driver, table, columns, row) {
  const json = new Set(["created_actor", "configuration", "calibration_snapshot", "approval_actor", "actor_snapshot"]);
  return driver.query(`INSERT INTO public.${table}(${columns.join(",")})
    VALUES(${columns.map((_, i) => `$${i + 1}`).join(",")})`, columns.map(k =>
    json.has(k) && row[k] !== null && typeof row[k] === "object" ? JSON.stringify(row[k]) : row[k]));
}
async function deniedInRollback(driver, sql, code = "42501") {
  const client = await driver.connect();
  try {
    await client.query("BEGIN");
    await rejectsSql(client.query(sql), code);
  } finally { await client.query("ROLLBACK"); client.release(); }
}

export function registerAlarmSecurityTests({ pool, readerPool, writerPool, repo, fixture, active, options }) {
  test("complete pool_devices prerequisite preserves source columns, defaults and primary key", async () => {
    assert.match(poolDevicesFixtureSql(), /"last_seen" timestamp with time zone NOT NULL/);
    const columns = await pool.query(`SELECT column_name,is_nullable,column_default FROM information_schema.columns
      WHERE table_schema='public' AND table_name='pool_devices' ORDER BY ordinal_position`);
    assert.deepEqual(columns.rows.map(c => c.column_name),
      ["id", "name", "type", "status", "last_seen", "created_at", "updated_at"]);
    assert.ok(columns.rows.every(c => c.is_nullable === "NO"));
    for (const name of ["created_at", "updated_at"])
      assert.equal(columns.rows.find(c => c.column_name === name).column_default, "now()");
    await rejectsSql(pool.query("INSERT INTO public.pool_devices(id) VALUES('missing-prerequisites')"), "23502");
    const primary = await pool.query(`SELECT count(*)::int AS n FROM pg_constraint
      WHERE conrelid='public.pool_devices'::regclass AND contype='p'`);
    assert.equal(primary.rows[0].n, 1);
  });

  test("alarm objects have a non-login migration owner and no definer-security functions", async () => {
    const owners = await pool.query(`SELECT c.relname,pg_get_userbyid(c.relowner) AS owner FROM pg_class c
      WHERE c.oid = ANY(ARRAY['public.alarm_policies'::regclass,'public.alarm_rule_states'::regclass,
        'public.sensor_incidents'::regclass,'public.sensor_incident_transitions'::regclass])`);
    assert.equal(owners.rows.length, 4);
    assert.ok(owners.rows.every(row => row.owner === alarmTestRoles.owner));
    const roles = await pool.query(`SELECT rolname,rolcanlogin,rolsuper,rolcreaterole,rolcreatedb,rolreplication,rolbypassrls
      FROM pg_roles WHERE rolname=ANY($1::text[])`, [Object.values(alarmTestRoles)]);
    assert.equal(roles.rows.length, 3);
    for (const role of roles.rows) {
      assert.equal(role.rolcanlogin, role.rolname !== alarmTestRoles.owner);
      for (const flag of ["rolsuper","rolcreaterole","rolcreatedb","rolreplication","rolbypassrls"])
        assert.equal(role[flag], false);
    }
    const functions = await pool.query(`SELECT prosecdef,proconfig FROM pg_proc
      WHERE pronamespace='public'::regnamespace AND proname LIKE 'sedad_alarm_v1_%'`);
    assert.ok(functions.rows.length > 10);
    assert.ok(functions.rows.every(row => row.prosecdef === false));
  });

  for (const [label, driver] of [["reader", readerPool], ["writer", writerPool]]) {
    test(`${label} connects directly as a restricted login, without inherited ownership`, async () => {
      const result = await driver.query(`SELECT current_user,session_user,
        pg_has_role(current_user,$1,'MEMBER') AS owner_member`, [alarmTestRoles.owner]);
      assert.deepEqual(result.rows[0], { current_user: alarmTestRoles[label],
        session_user: alarmTestRoles[label], owner_member: false });
    });
    for (const [description, sql] of [
      ["create schema", "CREATE SCHEMA forbidden_alarm_schema"],
      ["create public table", "CREATE TABLE public.forbidden_alarm_table(id int)"],
      ["create public function", "CREATE FUNCTION public.forbidden_alarm_function() RETURNS int LANGUAGE sql AS 'SELECT 1'"],
      ["create temporary table", "CREATE TEMP TABLE forbidden_alarm_temp(id int)"],
      ["alter schema", "ALTER SCHEMA public RENAME TO forbidden_alarm_schema"],
      ["disable policy trigger", "ALTER TABLE public.alarm_policies DISABLE TRIGGER alarm_policies_protect_insert"],
      ["drop history trigger", "DROP TRIGGER alarm_transitions_no_mutation ON public.sensor_incident_transitions"],
      ["create history trigger", "CREATE TRIGGER forbidden_alarm_trigger BEFORE DELETE ON public.sensor_incident_transitions FOR EACH ROW EXECUTE FUNCTION public.sedad_alarm_v1_reject_transition_mutation()"],
      ["alter validation function", "ALTER FUNCTION public.sedad_alarm_v1_text(text) SECURITY DEFINER"],
      ["change table ownership", `ALTER TABLE public.sensor_incidents OWNER TO ${alarmTestRoles.writer}`],
      ["assume owner role", `SET LOCAL ROLE ${alarmTestRoles.owner}`],
      ["create roles", "CREATE ROLE forbidden_alarm_role"],
      ["disable replication triggers", "SET LOCAL session_replication_role = replica"],
      ["delete history", "DELETE FROM public.sensor_incident_transitions"],
      ["truncate history", "TRUNCATE public.sensor_incident_transitions"],
      ["delete policies", "DELETE FROM public.alarm_policies"],
      ["truncate policies", "TRUNCATE public.alarm_policies CASCADE"],
    ]) test(`${label} cannot ${description}`, () => deniedInRollback(driver, sql));
  }
  test("reader cannot assume the writer role", () =>
    deniedInRollback(readerPool, `SET LOCAL ROLE ${alarmTestRoles.writer}`));
  test("future owner-created functions do not inherit PUBLIC or runtime execution", async () => {
    await pool.query("CREATE FUNCTION public.synthetic_private_future() RETURNS int LANGUAGE sql AS 'SELECT 1'");
    try {
      for (const driver of [readerPool, writerPool])
        await rejectsSql(driver.query("SELECT public.synthetic_private_future()"));
    } finally { await pool.query("DROP FUNCTION public.synthetic_private_future()"); }
  });

  test("reader repository can list, hydrate and read history but cannot bootstrap state", async () => {
    const c = await fixture(); const saved = await active(c);
    const reader = new PostgresAlarmRepository(readerPool, options);
    assert.equal((await reader.getPolicy(c, { policyId: "synthetic-policy", revision: 1 })).approvalState, "Approved");
    assert.deepEqual(await reader.getRuleState(c), saved);
    assert.equal((await reader.listIncidents(c, { limit: 10, cursor: null })).records.length, 1);
    assert.equal((await reader.listTransitions(c, saved.latestIncidentId, { limit: 10, cursor: null })).records.length, 1);
    await deniedInRollback(readerPool, "UPDATE public.alarm_rule_states SET row_version=row_version");
    await deniedInRollback(readerPool, "INSERT INTO public.alarm_rule_states SELECT * FROM public.alarm_rule_states");
  });

  test("writer cannot insert Approved history or promote a Draft even with forged metadata/GUC", async () => {
    const c = await fixture();
    const row = (await pool.query(`SELECT * FROM public.alarm_policies WHERE ${where}`, keys(c))).rows[0];
    await rejectsSql(insert(writerPool, "alarm_policies", POLICY_COLUMNS,
      { ...row, policy_id: "forbidden-approved-copy" }), "23514");
    const draft = await fixture(false);
    await deniedInRollback(writerPool, "UPDATE public.alarm_policies SET approval_state='Approved'");
    await pool.query(`GRANT UPDATE(approval_state) ON public.alarm_policies TO ${alarmTestRoles.writer}`);
    try {
      await deniedInRollback(writerPool, "SET LOCAL sedad.allow_approval='true'; UPDATE public.alarm_policies SET approval_state='Approved' WHERE approval_state='Draft'", "23514");
      await rejectsSql(pool.query(`UPDATE public.alarm_policies SET approval_state='Approved' WHERE ${where}`, keys(draft)), "23514");
    } finally {
      await pool.query(`REVOKE UPDATE(approval_state) ON public.alarm_policies FROM ${alarmTestRoles.writer}`);
    }
    assert.equal((await repo.getPolicy(draft, { policyId: "synthetic-policy", revision: 1 })).approvalState, "Draft");
    await rejectsSql(writerPool.query(`UPDATE public.alarm_policies SET row_version=row_version+1 WHERE ${where}`, keys(c)), "23514");
  });

  test("Draft and Approved policy identities are retained even for the fixture owner", async () => {
    for (const approved of [false, true]) {
      const c = await fixture(approved);
      await rejectsSql(pool.query(`DELETE FROM public.alarm_policies WHERE ${where}`, keys(c)), "23514");
      assert.ok(await repo.getPolicy(c, { policyId: "synthetic-policy", revision: 1 }));
    }
    await deniedInRollback(pool, "TRUNCATE public.alarm_policies CASCADE", "23514");
  });

  test("policy/history guards still reject deletion and truncation after accidental runtime DML grants", async () => {
    const c = await fixture(); await active(c);
    await pool.query(`GRANT DELETE,TRUNCATE ON public.alarm_policies,public.alarm_rule_states,
      public.sensor_incidents,public.sensor_incident_transitions TO ${alarmTestRoles.writer}`);
    try {
      for (const sql of [
        "DELETE FROM public.alarm_policies", "TRUNCATE public.alarm_policies CASCADE",
        "DELETE FROM public.sensor_incident_transitions", "TRUNCATE public.sensor_incident_transitions",
      ]) await deniedInRollback(writerPool, sql, "23514");
    } finally {
      await pool.query(`REVOKE DELETE,TRUNCATE ON public.alarm_policies,public.alarm_rule_states,
        public.sensor_incidents,public.sensor_incident_transitions FROM ${alarmTestRoles.writer}`);
    }
  });

  const draftCases = [
    ["empty identifier", { policy_id: "" }],
    ["control character", { rule_key: "bad\nrule" }],
    ["ECMAScript whitespace", { policy_id: "\u00a0bad" }],
    ["unknown configuration key", { configuration: { invented: true } }],
    ["non-object configuration", { configuration: [] }],
    ["numeric string", { configuration: { trip: "28" } }],
    ["non-finite JSON number", { configuration: '{"trip":1e309}' }],
    ["unsafe integer", { configuration: { triggerSamples: 9007199254740992 } }],
    ["fractional count", { configuration: { triggerSamples: 1.5 } }],
    ["duplicate diagnostics", { configuration: { validDiagnostics: ["test", "test"] } }],
    ["invalid diagnostic type", { configuration: { validDiagnostics: [null] } }],
    ["unknown actor key", { created_actor: { environment: "development", issuer: "https://synthetic.invalid",
      subject: "synthetic-subject", internalUserId: "synthetic-user", verified: true } }],
    ["wrong actor environment", { created_actor: { environment: "production", issuer: "https://synthetic.invalid",
      subject: "synthetic-subject", internalUserId: "synthetic-user" } }],
    ["credential-bearing issuer", { created_actor: { environment: "development", issuer: "https://user:fake@synthetic.invalid",
      subject: "synthetic-subject", internalUserId: "synthetic-user" } }],
    ["issuer path", { created_actor: { environment: "development", issuer: "https://synthetic.invalid/path",
      subject: "synthetic-subject", internalUserId: "synthetic-user" } }],
    ["foreign calibration device", { configuration: { calibrationProposal: { deviceId: "other-device" } } }],
    ["zero calibration scale", { configuration: { calibrationProposal: { scale: 0 } } }],
    ["invalid calibration expiry", { configuration: { calibrationProposal: { expiresAt: "not-time" } } }],
  ];
  for (const [name, change] of draftCases) test(`SQL rejects ${name} on writer Draft insertion`, async () => {
    const c = await fixture(false);
    const row = (await pool.query(`SELECT * FROM public.alarm_policies WHERE ${where}`, keys(c))).rows[0];
    await rejectsSql(insert(writerPool, "alarm_policies", POLICY_COLUMNS,
      { ...row, policy_id: "invalid-draft", ...change }), "23514");
  });
  test("SQL permits incomplete valid Draft configuration without inventing final approval", async () => {
    const c = await fixture(false);
    const row = (await pool.query(`SELECT * FROM public.alarm_policies WHERE ${where}`, keys(c))).rows[0];
    await insert(writerPool, "alarm_policies", POLICY_COLUMNS, { ...row, policy_id: "valid-partial",
      configuration: { calibrationProposal: { deviceId: c.deviceId, scale: 1 } } });
    assert.equal((await repo.getPolicy(c, { policyId: "valid-partial", revision: 1 })).approvalState, "Draft");
  });
  test("historical calibration matches its proposal, actor, reference, device and approval time", async () => {
    const c = await fixture();
    const row = (await pool.query(`SELECT * FROM public.alarm_policies WHERE ${where}`, keys(c))).rows[0];
    const proposed = { id: "synthetic-calibration", deviceId: c.deviceId, installationId: "synthetic-installation",
      inputField: "distance", inputUnit: "cm", outputUnit: "m", scale: 0.01, offset: 0,
      inputMin: 0, inputMax: 100, uncertaintyMetres: 0.01, expiresAt: 1000 };
    const configuration = { ...row.configuration, metric: "water-level", unit: "m", kind: "threshold",
      direction: "low", trip: 0.2, recover: 0.3, calibrationProposal: proposed };
    const snapshot = { ...proposed, schemaVersion: 1, approvedBy: row.approval_actor.internalUserId,
      approvedAt: Number(row.approved_at_ms), approvalActor: row.approval_actor, approvalReference: row.approval_reference };
    await insert(pool, "alarm_policies", POLICY_COLUMNS,
      { ...row, policy_id: "synthetic-calibrated", configuration, calibration_snapshot: snapshot });
    assert.equal((await repo.getPolicy(c, { policyId: "synthetic-calibrated", revision: 1 })).calibrationSnapshot.scale, 0.01);
    for (const change of [
      { deviceId: "other" }, { approvedBy: "other" }, { approvedAt: 2 }, { approvalReference: "other" },
      { extra: true }, { scale: 1 }, { approvalActor: { ...row.approval_actor, subject: "other" } },
    ]) await rejectsSql(insert(pool, "alarm_policies", POLICY_COLUMNS,
      { ...row, policy_id: "bad-calibration", configuration, calibration_snapshot: { ...snapshot, ...change } }), "23514");
  });

  for (const [name, change] of [
    ["incomplete Approved configuration", { configuration: {} }],
    ["inconsistent units", { unit: "ppm" }],
    ["missing valid diagnostics", { validDiagnostics: [] }],
    ["overlapping diagnostics", { faultDiagnostics: ["synthetic-only-valid"] }],
    ["non-hysteretic threshold", { kind: "threshold", direction: "high", trip: 2, recover: 2 }],
  ]) test(`SQL rejects ${name} even for historical fixture seeding`, async () => {
    const c = await fixture();
    const row = (await pool.query(`SELECT * FROM public.alarm_policies WHERE ${where}`, keys(c))).rows[0];
    const configuration = change.configuration ?? { ...row.configuration, ...change };
    await rejectsSql(insert(pool, "alarm_policies", POLICY_COLUMNS,
      { ...row, policy_id: "bad-historical", configuration }), "23514");
  });
  for (const [name, retired] of [
    ["duplicates", ["old", "old"]], ["null element", [null]], ["active ID", ["synthetic-policy"]],
    ["blank ID", [""]], ["trimmed ID", [" old"]], ["nested array", [["old"]]],
  ]) test(`SQL rejects retired-policy ${name}`, async () => {
    const c = await fixture(); await active(c);
    await rejectsSql(writerPool.query(`UPDATE public.alarm_rule_states SET retired_policy_ids=$5::text[] WHERE ${where}`,
      [...keys(c), retired]), "23514");
  });
  test("SQL rejects noncanonical retired-array bounds and accepts ordered distinct retired IDs", async () => {
    const c = await fixture(); await active(c);
    await rejectsSql(writerPool.query(`UPDATE public.alarm_rule_states SET retired_policy_ids='[0:0]={old}'::text[] WHERE ${where}`,
      keys(c)), "23514");
    await writerPool.query(`UPDATE public.alarm_rule_states SET retired_policy_ids=ARRAY['old-a','old-b'] WHERE ${where}`, keys(c));
    assert.deepEqual((await repo.getRuleState(c)).state.retiredPolicyIds, ["old-a", "old-b"]);
  });
  test("SQL enforces UTF-16 reason boundaries and rejects malformed transition actors", async () => {
    for (const [reason, expected] of [["a".repeat(1000),true], ["a".repeat(1001),false],
      ["😀".repeat(500),true], ["😀".repeat(501),false], [" bad",false], ["bad\u0001",false]]) {
      const r = await writerPool.query("SELECT public.sedad_alarm_v1_reason($1) AS valid", [reason]);
      assert.equal(r.rows[0].valid, expected);
    }
    const c = await fixture(); await active(c);
    const row = (await pool.query(`SELECT * FROM public.sensor_incident_transitions WHERE ${where}`, keys(c))).rows[0];
    for (const reason of ["", "😀".repeat(501), "bad\nreason"])
      await rejectsSql(insert(writerPool, "sensor_incident_transitions", TRANSITION_COLUMNS,
        { ...row, transition_id: "invalid-reason", reason }), "23514");
    await rejectsSql(insert(writerPool, "sensor_incident_transitions", TRANSITION_COLUMNS, {
      ...row, transition_id: "invalid-actor", resulting_version: 2, from_status: "Active", to_status: "Acknowledged",
      observation_id: null, actor_id: "different", actor_snapshot: {
        environment: c.environment, issuer: "https://synthetic.invalid", subject: "test", internalUserId: "not-different" },
    }), "23514");
  });
}
