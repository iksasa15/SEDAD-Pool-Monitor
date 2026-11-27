/**
 * Static source reads only. Never import Drizzle config, application startup,
 * operational DB modules, SQL executors or post-merge/release scripts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve, relative } from "node:path";

const root = process.env.SEDAD_ALARM_SOURCE_ROOT;
if (!root) throw new Error("Use only the dedicated alarm PostgreSQL offline runner.");
const read = path => readFile(resolve(root, path), "utf8");
const fresh = [
  "artifacts/api-server/ALARM_PERSISTENCE_PHASE2.md",
  "artifacts/api-server/test/fixtures/alarm-persistence-v1.sql",
  "artifacts/api-server/src/repositories/alarms/postgres-types.ts",
  "artifacts/api-server/src/repositories/alarms/postgres-row-mappers.ts",
  "artifacts/api-server/test/alarm-postgres-mappers-offline.test.mjs",
  "artifacts/api-server/test/alarm-postgres-boundaries-offline.test.mjs",
  "artifacts/api-server/test/run-alarm-postgres-offline.mjs",
  "artifacts/api-server/test/alarm-postgres-security.test.mjs",
  "artifacts/api-server/test/alarm-postgres-test-schema.mjs",
  "artifacts/api-server/test/fixtures/alarm-persistence-validation.sql",
  "artifacts/api-server/test/fixtures/alarm-test-roles.sql",
  "artifacts/api-server/test/fixtures/alarm-test-grants.sql",
];

test("all persistence fixtures and helpers are outside operational schema/migration discovery", async () => {
  for (const path of fresh) {
    assert.equal(relative(resolve(root, "lib/db"), resolve(root, path)).startsWith(".."), true);
    assert.ok((await read(path)).length > 0);
  }
  const config = await read("lib/db/drizzle.config.ts");
  assert.match(config, /schema:\s*path\.join\(__dirname,\s*["']\.\/src\/schema\/index\.ts["']\)/);
  const barrel = await read("lib/db/src/schema/index.ts");
  assert.doesNotMatch(barrel, /alarm-policies|alarm-rule-states|sensor-incidents|sensor-incident-transitions|repositories\/alarms/);
});

test("pure modules have no I/O, database imports, runtime registration or evaluation calls", async () => {
  for (const name of ["postgres-types.ts", "postgres-row-mappers.ts"]) {
    const source = await read(`artifacts/api-server/src/repositories/alarms/${name}`);
    // Comments are intentionally retained: no operational URL variable should
    // even be necessary in these pure modules.
    assert.doesNotMatch(source, /process\.|import\s*\(|require\s*\(|\bfetch\s*\(|\bDate\.now\s*\(/);
    assert.doesNotMatch(source, /["'](?:pg|postgres|@workspace\/db|node:|drizzle-orm)/);
    assert.doesNotMatch(source, /\b(?:Pool|Client)\s*\(|withRuleTransaction|writeAtomically|evaluateRule|checkCurrentEvaluationEligibility/);
  }
  const mapper = await read("artifacts/api-server/src/repositories/alarms/postgres-row-mappers.ts");
  assert.match(mapper, /decodeDraftPolicy/);
  assert.match(mapper, /decodeHistoricalPolicy/);
  assert.doesNotMatch(mapper, /VerifiedActorProvenance|initialRuleState/);
});

test("fixture is explicitly disposable/provisional and contains exactly four table declarations", async () => {
  const sql = await read("artifacts/api-server/test/fixtures/alarm-persistence-v1.sql");
  assert.match(sql, /PROVISIONAL DISPOSABLE TEST FIXTURE/);
  assert.match(sql, /NOT AN APPROVED OPERATIONAL MIGRATION/);
  const tables = [...sql.matchAll(/CREATE TABLE public\.([a-z_]+)\s*\(/g)].map(m => m[1]).sort();
  assert.deepEqual(tables, ["alarm_policies", "alarm_rule_states",
    "sensor_incident_transitions", "sensor_incidents"]);
  const statements = sql.replace(/--[^\n]*/g, "");
  assert.doesNotMatch(statements, /\b(?:INSERT|UPDATE|DELETE)\s+(?:INTO|FROM|public\.)/i);
  assert.doesNotMatch(statements, /\b(?:ALTER TABLE|GRANT|CREATE ROLE|CREATE DATABASE|TRUNCATE TABLE)\b/i);
});

test("prepared runner has no SQL executor or generic release invocation", async () => {
  const runner = await read("artifacts/api-server/test/run-alarm-postgres-offline.mjs");
  assert.doesNotMatch(runner, /from\s+["'](?:pg|postgres|@workspace\/db)/);
  assert.doesNotMatch(runner, /(?:exec|spawn)(?:File|Sync)?\(\s*["'](?:psql|pg_ctl|initdb|pnpm|bash|sh)["']/);
  assert.doesNotMatch(runner, /\.\.\.process\.env|process\.env\.(?:DATABASE_URL|PG[A-Z_]+)/);
  assert.match(runner, /HOME:\s*directory/);
  assert.match(runner, /incremental:\s*false/);
  assert.match(runner, /Unexpected dependency/);
  assert.match(runner, /Unexpected external/);
});
