import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { assertCleanEnvironment, readTarget, restrictConnections } from "./device-scoping-target.mjs";

// No app, DB singleton or publication module may initialize before this guard.
assertCleanEnvironment(process.env);
const target = await readTarget(process.env.SEDAD_SCOPING_TEST_CONFIG);
const transport = restrictConnections(target.host);
const { default: pg } = await import("pg");
const bootstrap = new pg.Pool({ host: target.host, port: target.port, database: target.database,
  user: target.user, ssl: false, connectionTimeoutMillis: 2000, idleTimeoutMillis: 1000 });
try {
  const identity = (await bootstrap.query(`SELECT current_database() AS name,
    inet_server_addr() AS address,current_setting('listen_addresses') AS listeners`)).rows[0];
  assert.deepEqual(identity, { name: target.database, address: null, listeners: "" });
  const { installAndVerifyFixture } = await import("./device-scoping-fixture.mjs");
  await installAndVerifyFixture(bootstrap);
} finally { await bootstrap.end(); }
const url = new URL(`postgresql://localhost:5432/${target.database}`);
url.username = target.user;
url.searchParams.set("host", target.host);
process.env.DATABASE_URL = url.href; // Generated only from the validated owned target.
const { default: app } = await import("../src/app.ts");
const { pool } = await import("@workspace/db");
const { DatabaseRecordsRepository } = await import("../src/repositories/database-records-repository.ts");
const { registerPublicationTests } = await import("./publication-db-cases.ts");
const token = "synthetic-device-scoping-test-token-only";
const repo = new DatabaseRecordsRepository();
let server;
let base;

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}/api/pool/sensor-readings`;
  transport.setHttpPort(server.address().port);
});
after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await pool.end();
  transport.restore();
});
beforeEach(async () => {
  process.env.SEDAD_DEVICE_ID = "pi-a";
  process.env.SEDAD_DEVICE_TOKEN = token;
  await pool.query(`TRUNCATE pool_sensor_readings, pi_device_associations, pool_devices CASCADE;
    INSERT INTO app_seed_markers(id) VALUES ('sedad-initial-mock-data-v1') ON CONFLICT DO NOTHING;
    INSERT INTO pool_devices(id,name,type,status,last_seen,created_at,updated_at) VALUES
      ('pi-a','A','Raspberry Pi','Offline','2000-01-01Z','2000-01-01Z','2000-01-01Z'),
      ('pi-b','B','Raspberry Pi','Offline','2000-01-01Z','2000-01-01Z','2000-01-01Z'),
      ('pi-unassigned','U','Raspberry Pi','Offline','2000-01-01Z','2000-01-01Z','2000-01-01Z'),
      ('camera-a','A','Camera','Offline','2000-01-01Z','2000-01-01Z','2000-01-01Z'),
      ('camera-b','B','Camera','Offline','2000-01-01Z','2000-01-01Z','2000-01-01Z'),
      ('camera-unassigned','U','Camera','Offline','2000-01-01Z','2000-01-01Z','2000-01-01Z'),
      ('net-a','A','Safety Net','Lowered','2000-01-01Z','2000-01-01Z','2000-01-01Z'),
      ('net-b','B','Safety Net','Lowered','2000-01-01Z','2000-01-01Z','2000-01-01Z'),
      ('net-unassigned','U','Safety Net','Lowered','2000-01-01Z','2000-01-01Z','2000-01-01Z');
    INSERT INTO pi_device_associations VALUES ('pi-a','camera-a','net-a'),('pi-b','camera-b','net-b');`);
});

registerPublicationTests();

const sample = (deviceId = "pi-a") => ({
  deviceId, temperature: 28, salinity: "Low", depth: 1.4,
  cameraStatus: "Online", safetyNetStatus: "Raised",
});
const post = (body = sample(), credential = token) => fetch(base, {
  method: "POST",
  headers: { "Content-Type": "application/json",
    ...(credential ? { "X-SEDAD-Device-Token": credential } : {}) },
  body: JSON.stringify(body),
});
async function devices() {
  return (await pool.query("SELECT * FROM pool_devices ORDER BY id")).rows;
}
async function readings() {
  return (await pool.query("SELECT * FROM pool_sensor_readings ORDER BY id")).rows;
}

test("real POST updates only assigned targets and the credential-bound Pi", async () => {
  const before = await devices();
  const response = await post({
    ...sample(), cameraDeviceId: "camera-b", safetyNetDeviceId: "net-b",
    authenticatedDevice: { deviceId: "pi-b" },
  });
  assert.equal(response.status, 201);
  const saved = await response.json();
  assert.equal(saved.deviceId, "pi-a");
  assert.equal((await readings()).length, 1);
  const after = await devices();
  const allowed = new Set(["pi-a", "camera-a", "net-a"]);
  assert.deepEqual(after.filter(d => !allowed.has(d.id)), before.filter(d => !allowed.has(d.id)));
  assert.equal(after.find(d => d.id === "camera-a").status, "Online");
  assert.equal(after.find(d => d.id === "net-a").status, "Raised");
  for (const id of allowed) {
    assert.equal(after.find(d => d.id === id).last_seen.toISOString(), saved.recordedAt);
  }
});

test("missing/invalid credentials and mismatched payload Pi cannot mutate anything", async () => {
  const original = await devices();
  for (const [body, credential, expected] of [
    [sample(), null, 401], [sample(), "invalid", 401],
    [sample("pi-b"), token, 403], [sample("camera-a"), token, 403],
    [{ ...sample(), deviceId: undefined }, token, 403],
  ]) {
    const response = await post(body, credential);
    assert.equal(response.status, expected);
    assert.deepEqual(await devices(), original);
    assert.deepEqual(await readings(), []);
  }
});

test("unassigned authenticated Pi returns explicit 409 and saves nothing", async () => {
  process.env.SEDAD_DEVICE_ID = "pi-unassigned";
  const original = await devices();
  const response = await post(sample("pi-unassigned"));
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, "DEVICE_ASSOCIATIONS_REQUIRED");
  assert.deepEqual(await devices(), original);
  assert.deepEqual(await readings(), []);
});

test("registered non-Pi credential identity is denied", async () => {
  process.env.SEDAD_DEVICE_ID = "camera-a";
  const original = await devices();
  assert.equal((await post(sample("camera-a"))).status, 403);
  assert.deepEqual(await devices(), original);
  assert.deepEqual(await readings(), []);
});

test("incorrect association types are rejected before any reading or device write", async () => {
  await pool.query("UPDATE pi_device_associations SET camera_device_id='pi-unassigned' WHERE pi_device_id='pi-a'");
  const original = await devices();
  const response = await post();
  assert.equal(response.status, 409);
  assert.deepEqual(await devices(), original);
  assert.deepEqual(await readings(), []);
});

test("database constraints forbid missing, reused or self-associated targets", async () => {
  for (const [sql, code] of [
    ["UPDATE pi_device_associations SET camera_device_id='missing' WHERE pi_device_id='pi-a'", "23503"],
    ["UPDATE pi_device_associations SET camera_device_id='camera-b' WHERE pi_device_id='pi-a'", "23505"],
    ["UPDATE pi_device_associations SET safety_net_device_id='net-b' WHERE pi_device_id='pi-a'", "23505"],
    ["UPDATE pi_device_associations SET camera_device_id='pi-a' WHERE pi_device_id='pi-a'", "23514"],
    ["DELETE FROM pool_devices WHERE id='camera-a'", "23503"],
  ]) {
    await assert.rejects(pool.query(sql), error => error.code === code);
  }
});

test("repository refuses a caller whose trusted identity differs from the payload", async () => {
  await assert.rejects(repo.createPoolSensorReading(sample("pi-b"), "pi-a"),
    error => error.status === 403 && error.code === "DEVICE_IDENTITY_MISMATCH");
  assert.deepEqual(await readings(), []);
});

test("reading edit cannot broadcast to unrelated device groups", async () => {
  const created = await repo.createPoolSensorReading(sample(), "pi-a");
  const before = await devices();
  await repo.updatePoolSensorReading(created.id, { cameraStatus: "Offline", safetyNetStatus: "Lowered" });
  const after = await devices();
  const allowed = new Set(["pi-a", "camera-a", "net-a"]);
  assert.deepEqual(after.filter(d => !allowed.has(d.id)), before.filter(d => !allowed.has(d.id)));
  assert.equal(after.find(d => d.id === "camera-a").status, "Offline");
  assert.equal(after.find(d => d.id === "net-a").status, "Lowered");
});

test("unassigned historical reading edit rolls back the reading and device state", async () => {
  const created = await repo.createPoolSensorReading(sample(), "pi-a");
  await pool.query("DELETE FROM pi_device_associations WHERE pi_device_id='pi-a'");
  const beforeDevices = await devices();
  const beforeReadings = await readings();
  await assert.rejects(repo.updatePoolSensorReading(created.id, { safetyNetStatus: "Lowered" }),
    error => error.code === "DEVICE_ASSOCIATIONS_REQUIRED");
  assert.deepEqual(await devices(), beforeDevices);
  assert.deepEqual(await readings(), beforeReadings);
});

test("a target write failure rolls back the reading, camera and Pi writes atomically", async () => {
  const original = await devices();
  await pool.query(`CREATE FUNCTION deny_test_net_write() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.id = 'net-a' THEN RAISE EXCEPTION 'synthetic write failure'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER deny_test_net BEFORE UPDATE ON pool_devices
      FOR EACH ROW EXECUTE FUNCTION deny_test_net_write();`);
  try {
    assert.equal((await post()).status, 500);
    assert.deepEqual(await readings(), []);
    assert.deepEqual(await devices(), original);
  } finally {
    await pool.query("DROP TRIGGER deny_test_net ON pool_devices; DROP FUNCTION deny_test_net_write()");
  }
});
