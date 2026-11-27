/** Private fixture setup only; imports one pure Drizzle definition, never DB startup. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { poolDevices } from "../../../lib/db/src/schema/pool-devices.ts";

export const alarmTestRoles = Object.freeze({
  owner: "sedad_alarm_migration_owner",
  reader: "sedad_alarm_runtime_reader",
  writer: "sedad_alarm_runtime_writer",
});
const quote = value => `"${value.replaceAll('"', '""')}"`;
export function poolDevicesFixtureSql() {
  const table = getTableConfig(poolDevices);
  assert.equal(table.name, "pool_devices");
  assert.equal(table.schema, undefined);
  // Fail if future constraints are introduced that this focused emitter cannot
  // faithfully preserve, rather than silently reducing the prerequisite.
  for (const key of ["indexes", "foreignKeys", "checks", "primaryKeys", "uniqueConstraints", "policies"])
    assert.equal(table[key]?.length ?? 0, 0, `Unsupported prerequisite metadata: ${key}`);
  assert.equal(table.enableRLS, false);
  assert.deepEqual(table.columns.map(c => c.name),
    ["id", "name", "type", "status", "last_seen", "created_at", "updated_at"]);
  const dialect = new PgDialect();
  return `CREATE TABLE public.${quote(table.name)} (${table.columns.map(column => {
    for (const feature of ["generated", "generatedIdentity", "defaultFn", "onUpdateFn"])
      assert.equal(column[feature], undefined, `Unsupported prerequisite column feature: ${feature}`);
    let sql = `${quote(column.name)} ${column.getSQLType()}`;
    if (column.primary) sql += " PRIMARY KEY";
    if (column.notNull) sql += " NOT NULL";
    if (column.default !== undefined) {
      const query = dialect.sqlToQuery(column.default);
      assert.deepEqual(query.params, []);
      sql += ` DEFAULT ${query.sql}`;
    }
    return sql;
  }).join(",")})`;
}

export async function prepareAlarmTestSchema(bootstrap, pg, config, source) {
  const base = { host: config.host, port: config.port, database: config.database,
    connectionTimeoutMillis: 2000, idleTimeoutMillis: 1000 };
  const fixture = name => readFile(resolve(source, `artifacts/api-server/test/fixtures/${name}`), "utf8");
  // Called only after the runner's target marker, private socket and identity checks.
  await bootstrap.query(await fixture("alarm-test-roles.sql"));
  const owner = new pg.Pool({ ...base, user: config.user,
    options: `-c role=${alarmTestRoles.owner}`, max: 16 });
  const install = async name => {
    try { await owner.query(await fixture(name)); }
    catch (error) {
      throw new Error(`Disposable fixture ${name} failed: SQLSTATE ${error.code ?? "unknown"}, position ${error.position ?? error.internalPosition ?? "unknown"}.`);
    }
  };
  try {
    await owner.query(poolDevicesFixtureSql());
    await install("alarm-persistence-validation.sql");
    await install("alarm-persistence-v1.sql");
    await install("alarm-test-grants.sql");
  } catch (error) { await owner.end(); throw error; }
  const reader = new pg.Pool({ ...base, user: alarmTestRoles.reader, max: 4 });
  const writer = new pg.Pool({ ...base, user: alarmTestRoles.writer, max: 16 });
  for (const pool of [owner, reader, writer]) pool.on("error", () => {});
  return { owner, reader, writer };
}
