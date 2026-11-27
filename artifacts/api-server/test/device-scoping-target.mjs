/** Must complete before importing any application or database entry point. */
import assert from "node:assert/strict";
import { lstat, readFile, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { userInfo } from "node:os";
import net from "node:net";

export function assertCleanEnvironment(env) {
  // Inspect names, never credential values. Run before importing pg/the app.
  assert.ok(!Object.keys(env).some(key => /^PG|^(DATABASE_URL|DIRECT_URL|NODE_OPTIONS|NODE_PATH|NODE_EXTRA_CA_CERTS|HTTPS?_PROXY|ALL_PROXY|CLERK_.*|SEDAD_DEVICE_.*)$/.test(key)),
    "Inherited database/identity/device/proxy/preload configuration forbidden.");
}

export function assertTarget(config, home) {
  assert.deepEqual(Object.keys(config).sort(),
    ["database", "host", "marker", "port", "root", "user"].sort());
  assert.match(home, /^\/tmp\/sedad-scope-[^/]+$/);
  assert.equal(config.marker, "sedad-private-device-scoping-v1");
  assert.equal(config.root, home);
  assert.equal(config.host, join(home, "socket"));
  assert.equal(config.port, 5432);
  assert.equal(config.user, userInfo().username);
  assert.equal(config.database, "sedad_sensor_scoping_test");
}

export async function readTarget(path) {
  assert.equal(typeof path, "string", "Private runner configuration required.");
  const home = dirname(path);
  // Reject arbitrary paths before opening even a config file.
  assert.ok(/^\/tmp\/sedad-scope-[^/]+$/.test(home), "Owned private configuration path required.");
  assert.equal(path, join(home, "test-target.json"));
  assert.equal(await realpath(path), path, "No symlink configuration.");
  for (const file of [home, path, join(home, "socket"), join(home, "data"), join(home, "data/postmaster.pid")]) {
    const info = await lstat(file);
    assert.equal(info.isSymbolicLink(), false);
    assert.equal(info.uid, process.getuid());
    assert.equal(info.mode & 0o077, 0, "Private paths required.");
  }
  const config = JSON.parse(await readFile(path, "utf8"));
  assertTarget(config, home);
  const pid = (await readFile(join(home, "data/postmaster.pid"), "utf8")).split("\n");
  assert.equal(pid[1], join(home, "data"));
  assert.equal(pid[3], "5432");
  assert.equal(pid[4], config.host);
  assert.equal(pid[5], "", "TCP listeners forbidden.");
  process.kill(Number(pid[0]), 0);
  return config;
}

export function assertConnection(args, socket, httpPort) {
  let first = args[0];
  if (Array.isArray(first)) first = first[0]; // Node's normalized connect arguments.
  if (typeof first === "string" && first.startsWith("/")) {
    assert.equal(first, join(socket, ".s.PGSQL.5432"), "Unowned Unix socket refused.");
    return;
  }
  const options = typeof first === "object" && first !== null
    ? first : { port: first, host: args[1] };
  if (options.path) {
    assert.equal(options.path, join(socket, ".s.PGSQL.5432"), "Unowned Unix socket refused.");
    return;
  }
  assert.equal(options.host, "127.0.0.1", "External/ambiguous hosts refused before connection.");
  assert.ok(Number.isInteger(httpPort) && httpPort > 0, "Test HTTP server not registered.");
  assert.equal(Number(options.port), httpPort, "Only the test-owned HTTP server is allowed.");
}

export function restrictConnections(socket) {
  const connect = net.Socket.prototype.connect;
  let httpPort;
  net.Socket.prototype.connect = function (...args) {
    assertConnection(args, socket, httpPort);
    return Reflect.apply(connect, this, args);
  };
  return {
    setHttpPort(value) { assert.ok(Number.isInteger(value) && value > 0); httpPort = value; },
    restore() { net.Socket.prototype.connect = connect; },
  };
}
