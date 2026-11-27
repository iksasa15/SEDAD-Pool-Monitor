import assert from "node:assert/strict";
import { test } from "node:test";
import { userInfo } from "node:os";
import { assertCleanEnvironment, assertTarget, assertConnection, readTarget } from "./device-scoping-target.mjs";
const home = "/tmp/sedad-scope-synthetic";
const config = { root: home, host: `${home}/socket`, user: userInfo().username,
  database: "sedad_sensor_scoping_test", port: 5432, marker: "sedad-private-device-scoping-v1" };

test("inherited credential/proxy/preload names fail before their values can be read", () => {
  assertCleanEnvironment({ PATH: "/synthetic/path", HOME: home, NODE_ENV: "test" });
  for (const key of ["DATABASE_URL", "PGPASSWORD", "PGHOST", "PGSERVICEFILE", "CLERK_SECRET_KEY",
    "SEDAD_DEVICE_TOKEN", "NODE_OPTIONS", "NODE_PATH", "HTTP_PROXY", "HTTPS_PROXY"]) {
    const env = Object.defineProperty({}, key, { enumerable: true, get() { throw Error("Value must not be read"); } });
    assert.throws(() => assertCleanEnvironment(env), /Inherited database/);
  }
});

test("target guard accepts only the exact owned fixture target shape", () => {
  assertTarget(config, home);
  for (const patch of [
    { host: "hosted.example.invalid" }, { host: "/tmp/other/socket" },
    { root: "/tmp/other" }, { database: "operational" }, { port: 5433 },
    { marker: "other" }, { user: "other-user" }, { connectionString: "synthetic-untrusted" },
  ]) assert.throws(() => assertTarget({ ...config, ...patch }, home));
  assert.throws(() => assertTarget(config, "/tmp/sedad-scope-synthetic/nested"));
});
test("missing runner proof is rejected before application imports", async () => {
  await assert.rejects(readTarget(undefined));
  await assert.rejects(readTarget("/home/synthetic/credentials.json"), /Owned private configuration path/);
  await assert.rejects(readTarget(`${home}/other.json`), /test-target\.json/);
});
test("transport guard permits only the owned Unix socket and registered HTTP endpoint", () => {
  for (const args of [
    [`${config.host}/.s.PGSQL.5432`],
    [{ path: `${config.host}/.s.PGSQL.5432` }],
    [{ host: "127.0.0.1", port: 45678 }],
    [[{ host: "127.0.0.1", port: 45678 }]],
    [45678, "127.0.0.1"],
  ]) assertConnection(args, config.host, 45678);
  for (const args of [
    ["/tmp/other/.s.PGSQL.5432"], [{ host: "db.example.invalid", port: 5432 }],
    [{ host: "localhost", port: 45678 }], [{ host: "127.0.0.1", port: 5432 }],
    [{ path: "/var/run/postgresql/.s.PGSQL.5432" }], [5432],
  ]) assert.throws(() => assertConnection(args, config.host, 45678));
  assert.throws(() => assertConnection([{ host: "127.0.0.1", port: 45678 }], config.host, undefined));
});
