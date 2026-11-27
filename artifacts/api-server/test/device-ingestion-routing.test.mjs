import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { build } from "esbuild";

// Bundle the actual app, routers, validators and device middleware in memory.
// Only external identity providers and persistence are replaced. No database,
// real credentials, production requests, or generated test files are involved.
const require = createRequire(import.meta.url);
const token = "synthetic-routing-device-token-only";
const deviceId = "synthetic-routing-pi";
const fixtureKey = "__sedadDeviceRoutingFixture";

async function loadApp(production, state) {
  globalThis[fixtureKey] = state;
  const stubs = {
    // Transitive services now import DB-backed modules too. Keep this existing
    // routing-only suite independent of any connection URL or live database.
    "@workspace/db": `
      export * from ${JSON.stringify(new URL("../../../lib/db/src/schema/index.ts", import.meta.url).pathname)};
      const denied = new Proxy({}, { get() { throw new Error("Unexpected database access in routing-only test"); } });
      export const db = denied, pool = denied;
    `,
    "./lib/logger": `
      import pino from "pino";
      export const logger = pino({ level: "silent" });
    `,
    "@clerk/express": `
      const state = globalThis.${fixtureKey};
      export function clerkMiddleware() {
        return (_req, _res, next) => { state.sessions++; next(); };
      }
      export function getAuth() { state.authReads++; return { userId: null }; }
    `,
    "./services/user-access": `
      export async function findPrincipal() {
        throw new Error("Device requests must not resolve a user");
      }
    `,
    "../services/records": `
      const state = globalThis.${fixtureKey};
      export const recordsRepository = new Proxy({
        async getPoolDevice(id) {
          state.lookups++;
          return state.registered ? { id, type: state.deviceType } : undefined;
        },
        async createEsp32Telemetry(input, authenticatedId) {
          state.writes.push({ input, authenticatedId });
          return { ...input, id: "fixture-reading",
            recordedAt: new Date("2026-01-01T00:00:00Z") };
        },
      }, { get(target, key) {
        if (key in target) return target[key];
        return () => { throw new Error("Unexpected repository access"); };
      } });
    `,
    "../services/pool-data": `
      const denied = () => { throw new Error("Unexpected pool data access"); };
      export const getCurrentPoolStatus = denied, getAlertHistory = denied,
        getAlertById = denied, createTestAlert = denied, updateAlert = denied;
    `,
  };
  const result = await build({
    entryPoints: [new URL("../src/app.ts", import.meta.url).pathname],
    bundle: true, write: false, platform: "node", format: "cjs", metafile: true,
    logLevel: "silent",
    plugins: [{
      name: "isolated-auth-and-persistence",
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, args =>
          Object.hasOwn(stubs, args.path)
            ? { path: args.path, namespace: "fixture" } : undefined);
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({
          contents: stubs[args.path], loader: "js",
          resolveDir: new URL("..", import.meta.url).pathname,
        }));
      },
    }],
  });
  assert.ok(!Object.keys(result.metafile.inputs).some(path => /lib\/db\/src\/index\.ts$/.test(path)),
    "Routing-only tests must not initialize the real DB singleton.");
  const env = {
    NODE_ENV: production ? "production" : "development",
    SEDAD_DEVICE_ID: deviceId, SEDAD_DEVICE_TOKEN: token, LOG_LEVEL: "silent",
    CLERK_PUBLISHABLE_KEY: `pk_${production ? "live" : "test"}_${Buffer.from("clerk.pool.example.org$").toString("base64")}`,
    CLERK_SECRET_KEY: production ? "sk_live_synthetic" : "sk_test_synthetic",
    REPLIT_APP_URL: "https://pool.example.org",
    REPLIT_DOMAINS: "pool.example.org",
  };
  Object.assign(process.env, env);
  const module = { exports: {} };
  new Function("require", "module", "exports", "__filename", "__dirname",
    result.outputFiles[0].text)(
    require, module, module.exports, import.meta.filename, import.meta.dirname);
  return module.exports.default;
}

for (const production of [false, true]) {
  test(`full ingestion routing (${production ? "production" : "development"})`, async () => {
    const originalEnv = { ...process.env };
    const state = {
      sessions: 0, authReads: 0, lookups: 0, writes: [],
      registered: true, deviceType: "Raspberry Pi",
    };
    let server;
    try {
      const app = await loadApp(production, state);
      server = app.listen(0, "127.0.0.1");
      await new Promise(resolve => server.once("listening", resolve));
      const base = `http://127.0.0.1:${server.address().port}/api`;
      const payload = {
        deviceId, temperature: 28, tds: 300, voltage: 1,
        distance: null, water_depth: null,
        ai_status: "fixture", net_status: "fixture",
        temperature_status: "fixture", tds_status: "fixture",
        distance_status: "fixture",
      };
      const send = async (path, body = payload, credential = token, method = "POST") => {
        const response = await fetch(base + path, {
          method, headers: {
            "X-Forwarded-Host": "pool.example.org",
            "X-Forwarded-Proto": "https", "Content-Type": "application/json",
            ...(credential ? { "X-SEDAD-Device-Token": credential } : {}),
          },
          ...(method === "GET" ? {} : { body: JSON.stringify(body) }),
        });
        return { status: response.status, body: await response.json() };
      };

      for (const path of ["/pool/esp32-telemetry", "/pool/sensor-readings"]) {
        for (const credential of [null, "wrong"]) {
          const denied = await send(path, payload, credential);
          assert.equal(denied.status, 401);
          assert.equal(denied.body.error, "A valid device token is required.");
        }
        assert.equal((await send(path, { ...payload, deviceId: "other-pi" })).status, 403);
      }
      assert.equal((await send("/pool/esp32-telemetry", { deviceId })).status, 400);
      state.registered = false;
      assert.equal((await send("/pool/esp32-telemetry")).status, 403);
      state.registered = true;
      state.deviceType = "Camera";
      assert.equal((await send("/pool/esp32-telemetry")).status, 403);
      state.deviceType = "Raspberry Pi";
      assert.equal(state.writes.length, 0);
      const saved = await send("/pool/esp32-telemetry");
      assert.equal(saved.status, 201);
      assert.equal(state.writes.length, 1);
      assert.deepEqual(state.writes[0], { input: payload, authenticatedId: deviceId });
      assert.equal(saved.body.distance, null);
      assert.equal(saved.body.water_depth, null);
      assert.equal(state.sessions, 0);
      assert.equal(state.authReads, 0);
      assert.equal((await send("/healthz", null, null, "GET")).status, 200);
      assert.equal(state.sessions, 0);

      // Device credentials must not exempt reads, other mutations, or variants.
      for (const [method, path] of [
        ["GET", "/pool/esp32-telemetry"], ["GET", "/pool/devices"],
        ["POST", "/family-members"], ["PATCH", "/pool/esp32-telemetry"],
        ["POST", "/pool/esp32-telemetry/"],
        ["POST", "/pool/esp32-telemetry-extra"],
      ]) {
        const denied = await send(path, payload, token, method);
        assert.equal(denied.status, 401, `${method} ${path}`);
        assert.equal(denied.body.code, "UNAUTHENTICATED");
      }
      assert.equal(state.writes.length, 1);
    } finally {
      if (server) await new Promise(resolve => server.close(resolve));
      for (const key of Object.keys(process.env)) {
        if (!(key in originalEnv)) delete process.env[key];
      }
      Object.assign(process.env, originalEnv);
      delete globalThis[fixtureKey];
    }
  });
}
