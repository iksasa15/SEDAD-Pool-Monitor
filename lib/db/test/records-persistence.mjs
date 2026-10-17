import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import pg from "pg";

const phase = process.argv.filter((arg) => arg !== "--")[2];
assert.ok(
  ["migrations", "prepare", "verify", "cleanup"].includes(phase),
  "Choose migrations, prepare, verify, or cleanup",
);
const snapshotFile = new URL("../../../tmp/records-persistence.json", import.meta.url);
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

async function request(path, method = "GET", body, status = 200) {
  const response = await fetch(`http://localhost:80/api${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  assert.equal(response.status, status, `${method} ${path}: unexpected status`);
  return status === 204 || status === 404 ? undefined : response.json();
}

async function save(snapshot) {
  await mkdir(new URL(".", snapshotFile), { recursive: true });
  await writeFile(snapshotFile, JSON.stringify(snapshot), { mode: 0o600 });
}

async function prepare() {
  await mkdir(new URL(".", snapshotFile), { recursive: true });
  // Never overwrite an unfinished run's recovery information.
  await writeFile(snapshotFile, "{}", { flag: "wx", mode: 0o600 });
  const [user] = await request("/users");
  assert.ok(user, "A demo user is required");
  const devices = await request("/pool/devices");
  const device = devices.find((row) => row.type === "Raspberry Pi");
  assert.ok(device, "A demo Raspberry Pi record is required (no hardware is used)");
  const preferences = await request(`/users/${user.id}/notification-preferences`);
  const snapshot = { user, preferences, devices, created: [], expected: [], deleted: [] };
  await save(snapshot);
  const suffix = randomUUID();

  async function create(path, input) {
    const row = await request(path, "POST", input, 201);
    snapshot.created.push({ path, id: row.id });
    await save(snapshot);
    return row;
  }
  async function patch(path, input) {
    const row = await request(path, "PATCH", input);
    snapshot.expected.push({ path, row });
    await save(snapshot);
    return row;
  }
  await patch(`/users/${user.id}`, { name: `Persistence ${suffix}` });
  await patch(`/users/${user.id}/notification-preferences`, {
    emergencyAlerts: !preferences.emergencyAlerts,
  });

  for (const [path, input, update] of [
    ["/family-members", {
      name: "Persistence member", email: `${suffix}@example.com`, role: "Family Member",
    }, { name: "Updated persistence member" }],
    ["/emergency-contacts", {
      name: "Persistence contact", phone: "+966 50 000 0999", relation: "Test",
    }, { relation: "Updated test contact", priority: 7 }],
  ]) {
    const row = await create(path, input);
    await patch(`${path}/${row.id}`, update);
    const deleted = await create(path, input);
    await request(`${path}/${deleted.id}`, "DELETE", undefined, 204);
    snapshot.deleted.push(`${path}/${deleted.id}`);
    await save(snapshot);
  }
  const reading = await create("/pool/sensor-readings", {
    deviceId: device.id, temperature: 26.5, depth: 1.2,
    salinity: "Low", cameraStatus: "Online", safetyNetStatus: "Lowered",
  });
  await patch(`/pool/sensor-readings/${reading.id}`, { temperature: 27.5, depth: 1.3 });
  // Do this last: creating readings also updates the associated devices.
  await patch(`/pool/devices/${device.id}`, {
    name: `Persistence device ${suffix}`, status: "Offline",
    lastSeen: "2026-01-01T12:00:00.000Z",
  });
  for (const row of await request("/pool/devices")) {
    if (row.id !== device.id) {
      snapshot.expected.push({ path: `/pool/devices/${row.id}`, row });
    }
  }
  await save(snapshot);
  console.log("Prepared records. Restart the API Server workflow, then run verify.");
}

async function verify() {
  const snapshot = JSON.parse(await readFile(snapshotFile, "utf8"));
  assert.equal(snapshot.expected?.length, 5 + snapshot.devices.length, "Preparation did not finish");
  for (const { path, row } of snapshot.expected) {
    assert.deepEqual(await request(path), row, `Record changed after restart: ${path}`);
  }
  for (const path of snapshot.deleted) await request(path, "GET", undefined, 404);
  for (const path of ["/family-members", "/emergency-contacts", "/pool/sensor-readings"]) {
    const rows = await request(path);
    for (const entry of snapshot.expected.filter((entry) =>
      entry.path.startsWith(`${path}/`))) {
      assert.ok(rows.some((row) => row.id === entry.row.id), `Missing from ${path}`);
    }
  }
  console.log("PASS: created, updated, and deleted records survived the API restart.");
}

async function cleanup() {
  const snapshot = JSON.parse(await readFile(snapshotFile, "utf8"));
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const tables = {
      "/family-members": "family_members",
      "/emergency-contacts": "emergency_contacts",
      "/pool/sensor-readings": "pool_sensor_readings",
    };
    for (const { path, id } of snapshot.created ?? []) {
      assert.ok(tables[path]);
      await client.query(`DELETE FROM "${tables[path]}" WHERE id = $1`, [id]);
    }
    if (snapshot.user) {
      await client.query("UPDATE users SET name = $1, updated_at = $2 WHERE id = $3",
        [snapshot.user.name, snapshot.user.updatedAt, snapshot.user.id]);
      await client.query(
        "UPDATE notification_preferences SET emergency_alerts = $1 WHERE user_id = $2",
        [snapshot.preferences.emergencyAlerts, snapshot.user.id],
      );
    }
    for (const device of snapshot.devices ?? []) {
      await client.query(
        "UPDATE pool_devices SET name = $1, status = $2, last_seen = $3, updated_at = $4 WHERE id = $5",
        [device.name, device.status, device.lastSeen, device.updatedAt, device.id],
      );
    }
    await client.query("COMMIT");
    await unlink(snapshotFile);
    console.log("Test rows removed and original field values restored.");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function migrations() {
  const sql = await readFile(new URL("../drizzle/0000_records_baseline.sql", import.meta.url), "utf8");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query('CREATE SCHEMA "records_migration_test"');
    await client.query('SET LOCAL search_path TO "records_migration_test"');
    // Generated foreign keys name the public schema. Test them against the
    // isolated schema instead; never touch the application's actual tables.
    await client.query(sql.replaceAll('"public".', '"records_migration_test".'));
    const { rows } = await client.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = $1",
      ["records_migration_test"],
    );
    assert.equal(rows.length, 8);
    const constraints = await client.query(
      "SELECT constraint_name FROM information_schema.table_constraints WHERE table_schema = $1 AND constraint_type = 'FOREIGN KEY'",
      ["records_migration_test"],
    );
    assert.equal(constraints.rows.length, 2);
    console.log("PASS: baseline creates all eight tables and both foreign keys.");
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
}

try {
  await ({ migrations, prepare, verify, cleanup })[phase]();
} finally {
  await pool.end();
}
