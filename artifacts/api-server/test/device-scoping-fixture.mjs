/** Source-defined test schema only. Never imports DB startup or reads SQL files. */
import assert from "node:assert/strict";
import { is, SQL } from "drizzle-orm";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import {
  appSeedMarkers, emergencyContacts, familyMembers, notificationPreferences,
  poolAlerts, poolDevices, poolSensorReadings, users, piDeviceAssociations, scopedAccessGrants,
} from "../../../lib/db/src/schema/index.ts";

const tables = [appSeedMarkers, emergencyContacts, familyMembers, notificationPreferences,
  poolAlerts, poolDevices, poolSensorReadings, users, piDeviceAssociations, scopedAccessGrants];
const quote = name => `"${name.replaceAll('"', '""')}"`;
const columns = values => values.map(c => quote(c.name)).join(",");
const dialect = new PgDialect();
const expression = value => {
  const query = dialect.sqlToQuery(value);
  assert.deepEqual(query.params, [], "Parameterized fixture DDL requires explicit review.");
  return query.sql;
};
function defaultSql(value) {
  if (is(value, SQL)) return expression(value);
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") return `'${value.replaceAll("'", "''")}'`;
  assert.fail("Unsupported source default; do not silently discard it.");
}

export function sourceFixtureSql() {
  const statements = [], foreign = [], expected = [];
  for (const table of tables) {
    const t = getTableConfig(table), definitions = [];
    assert.equal(t.schema, undefined);
    assert.equal(t.enableRLS, false);
    for (const feature of ["indexes", "policies"])
      assert.equal(t[feature].length, 0, `Unsupported source feature: ${feature}`);
    for (const c of t.columns) {
      for (const feature of ["generated", "generatedIdentity", "defaultFn", "onUpdateFn"])
        assert.equal(c[feature], undefined, `Unsupported source feature: ${feature}`);
      assert.ok(["text", "boolean", "integer", "double precision", "timestamp with time zone"].includes(c.getSQLType()));
      let definition = `${quote(c.name)} ${c.getSQLType()}`;
      if (c.primary) definition += " PRIMARY KEY";
      if (c.notNull) definition += " NOT NULL";
      if (c.isUnique) {
        assert.ok(c.uniqueType === undefined || c.uniqueType === "distinct",
          "Unsupported UNIQUE null semantics require explicit fixture review.");
        definition += ` CONSTRAINT ${quote(c.uniqueName)} UNIQUE`;
      }
      if (c.default !== undefined) definition += ` DEFAULT ${defaultSql(c.default)}`;
      definitions.push(definition);
    }
    for (const pk of t.primaryKeys)
      definitions.push(`CONSTRAINT ${quote(pk.getName())} PRIMARY KEY (${columns(pk.columns)})`);
    for (const unique of t.uniqueConstraints) {
      assert.equal(unique.nullsNotDistinct, false);
      definitions.push(`CONSTRAINT ${quote(unique.getName())} UNIQUE (${columns(unique.columns)})`);
    }
    for (const check of t.checks)
      definitions.push(`CONSTRAINT ${quote(check.name)} CHECK (${expression(check.value)})`);
    statements.push(`CREATE TABLE public.${quote(t.name)} (${definitions.join(",")});`);
    for (const fk of t.foreignKeys) {
      const ref = fk.reference();
      assert.ok(tables.includes(ref.foreignTable), "Foreign prerequisite missing from fixture.");
      assert.ok(["no action", "cascade"].includes(fk.onDelete));
      assert.equal(fk.onUpdate, "no action");
      foreign.push(`ALTER TABLE public.${quote(t.name)} ADD CONSTRAINT ${quote(fk.getName())}
        FOREIGN KEY (${columns(ref.columns)}) REFERENCES public.${quote(getTableConfig(ref.foreignTable).name)}
        (${columns(ref.foreignColumns)}) ON DELETE ${fk.onDelete} ON UPDATE ${fk.onUpdate};`);
    }
    expected.push(t);
  }
  // Explicit historical legacy bridge: preserve the original publication test's
  // nullable user_id, absent approved_at and lack of a modern scope CHECK.
  statements.push(`CREATE TABLE public.user_access_grants(
    clerk_subject text PRIMARY KEY, user_id text UNIQUE REFERENCES public.users(id),
    pool_scope text NOT NULL, revoked_at timestamptz);`);
  return { sql: [...statements, ...foreign].join("\n"), expected };
}

export async function installAndVerifyFixture(pool) {
  const { sql, expected } = sourceFixtureSql();
  await pool.query(sql);
  for (const t of expected) {
    const actual = (await pool.query(`SELECT a.attname,format_type(a.atttypid,a.atttypmod) AS type,
      a.attnotnull,a.atthasdef FROM pg_attribute a WHERE a.attrelid=$1::regclass
      AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`, [`public.${t.name}`])).rows;
    assert.deepEqual(actual, t.columns.map(c => ({
      attname: c.name, type: c.getSQLType(),
      attnotnull: c.notNull || c.primary || t.primaryKeys.some(pk => pk.columns.includes(c)),
      atthasdef: c.default !== undefined,
    })), `Source columns/defaults/nullability drifted: ${t.name}`);
    const constraints = (await pool.query(`SELECT conname,contype,convalidated FROM pg_constraint
      WHERE conrelid=$1::regclass ORDER BY conname`, [`public.${t.name}`])).rows;
    const want = [
      ...t.columns.filter(c => c.primary).map(() => [`${t.name}_pkey`, "p"]),
      ...t.primaryKeys.map(c => [c.getName(), "p"]),
      ...t.columns.filter(c => c.isUnique).map(c => [c.uniqueName, "u"]),
      ...t.uniqueConstraints.map(c => [c.getName(), "u"]),
      ...t.foreignKeys.map(c => [c.getName(), "f"]),
      ...t.checks.map(c => [c.name, "c"]),
    ].map(([conname, contype]) => ({ conname, contype, convalidated: true }))
      .sort((a, b) => a.conname.localeCompare(b.conname, "en"));
    assert.deepEqual(constraints, want, `Source constraints drifted: ${t.name}`);
  }
  assert.equal((await pool.query(`SELECT count(*) FROM information_schema.columns
    WHERE table_schema='public' AND table_name='user_access_grants'`)).rows[0].count, "4");
  assert.equal((await pool.query(`SELECT is_nullable FROM information_schema.columns
    WHERE table_schema='public' AND table_name='user_access_grants' AND column_name='user_id'`)).rows[0].is_nullable, "YES");
  assert.equal((await pool.query(`SELECT count(*) FROM pg_tables WHERE tablename='__drizzle_migrations'`)).rows[0].count, "0");
}
