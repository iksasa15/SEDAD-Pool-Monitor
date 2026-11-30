/** Actual Clerk middleware + locally signed JWT verification; no fake subject
 * provider, no SDK auth bypass, no Clerk HTTP, no operational app/DB import. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFile, writeFile, chmod } from "node:fs/promises";
import { join } from "node:path";
import { createServer, request as httpRequest } from "node:http";
import express from "express";
import { clerkMiddleware } from "@clerk/express";
import { createMotorSimulationRuntime } from "../src/services/motors/api/runtime.ts";
import { installMotorRuntime, closeMotorRuntime } from "../src/services/motors/api/runtime-slot.ts";
import { motorSessionAuthorization, motorRuntimeBoundary } from "../src/middleware/motor-session-authorization.ts";
import { createSafetyNetCommandRouter } from "../src/routes/safety-net-commands.ts";
import { lookupPrincipal } from "../src/services/principal-lookup.ts";
import { SimulatedMotorCommandService } from "../src/services/motors/simulated-backend/command-service.ts";

const issuer = "https://synthetic.clerk.accounts.dev";
const publicKey = `pk_test_${Buffer.from("synthetic.clerk.accounts.dev$").toString("base64")}`;
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwtKey = keys.publicKey.export({ type: "spki", format: "pem" });
const token = (changes = {}, badSignature = false) => {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "synthetic-runtime" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({
    iss: issuer, sub: "runtime-subject", sid: "sess_synthetic_runtime", azp: "http://localhost",
    iat: now - 5, nbf: now - 5, exp: now + 120, v: 2, sts: "active", ...changes,
  })).toString("base64url");
  const input = `${header}.${payload}`;
  const signature = sign("RSA-SHA256", Buffer.from(input), keys.privateKey).toString("base64url");
  return `${input}.${badSignature ? "invalid" : signature}`;
};
const base = "/api/pool/safety-net";
const scope = { environment: "synthetic-runtime", poolScope: "sedad-existing-pool" };
const simulationLimits = { sessionMs: 60000, heartbeatMs: 30000, grantMs: 10000, maxRecords: 500 };

export function registerMotorRuntimeTests({ admin, writer, config, registerRepository }) {
  const file = join(config.root, "runtime.json");
  const settings = () => ({
    version: 1, environment: scope.environment,
    associations: [{ safetyNetDeviceId: "net-a", piDeviceId: "pi-a" }],
    simulationLimits, commandTtlMs: 5000,
    storageLimits: { connectMs: 2000, lockMs: 1000, statementMs: 3000, idleMs: 5000,
      operationMs: 6000, maxRows: 2000, maxJournalSteps: 4000, maxJsonBytes: 524288 },
  });
  const configuration = overrides => ({
    mode: "private-postgres", configurationFile: file, nodeEnvironment: "test",
    deployed: false, publishableKey: publicKey, ...overrides,
  });
  async function fixture(modify = x => x) {
    await admin().query(await readFile(join(config.root, "motor-runtime-grants.sql"), "utf8"));
    await admin().query("TRUNCATE scoped_access_grants,user_access_grants");
    await admin().query(`INSERT INTO scoped_access_grants
      (environment,issuer,clerk_subject,user_id,pool_scope,approval_reference)
      VALUES('development',$1,'runtime-subject','owner-a',$2,'synthetic-approval')`, [issuer, scope.poolScope]);
    await writeFile(file, JSON.stringify(modify(settings())), { mode: 0o600 });
    const runtime = await createMotorSimulationRuntime(configuration());
    registerRepository(runtime); // root afterEach closes the real private pool.
    return runtime;
  }
  async function withApi(runtime, work) {
    if (runtime) installMotorRuntime(runtime);
    const app = express();
    app.use(express.json());
    app.use(clerkMiddleware({
      publishableKey: publicKey, secretKey: "sk_test_synthetic_offline_only",
      jwtKey, authorizedParties: ["http://localhost"],
    }));
    // This IS the middleware used in app.ts, reading verified SDK getAuth.
    app.use("/api", motorRuntimeBoundary, motorSessionAuthorization({
      publishableKey: publicKey, production: false,
      findPrincipal: identity => runtime ? runtime.findPrincipal(identity)
        : lookupPrincipal(writer(), identity, publicKey, false),
    }), createSafetyNetCommandRouter()); // no injected facade/test service
    app.use((_error, _req, res, _next) => res.status(401).json({ code: "UNAUTHENTICATED" }));
    const server = createServer(app);
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const request = (path, body, jwt = token()) => new Promise((resolve, reject) => {
      const req = httpRequest({
        host: "127.0.0.1", port: server.address().port, path,
        method: body === undefined ? "GET" : "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json",
          ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}) },
      }, response => {
        let text = "";
        response.setEncoding("utf8"); response.on("data", x => { text += x; });
        response.on("end", () => {
          try { resolve({ status: response.statusCode, body: JSON.parse(text) }); }
          catch (error) { reject(error); }
        });
      });
      req.on("error", reject); req.setTimeout(5000, () => req.destroy(new Error("Owned HTTP timeout")));
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
    try { await work(request); }
    finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      await closeMotorRuntime();
    }
  }
  async function acquire(runtime) {
    const device = {};
    const setup = new SimulatedMotorCommandService({
      scope, associations: [{ ...scope, safetyNetDeviceId: "net-a", piDeviceId: "pi-a" }],
      repository: runtime.repository, limits: simulationLimits, commandTtlMs: 5000, clock: () => 0,
      authorization: { verify: async context => context === device ? { ...scope, kind: "DEVICE", id: "pi-a" } : null },
    });
    return setup.openSession(device, "net-a", { bootId: "runtime-boot", sessionId: "runtime-session" });
  }
  const intent = session => ({ safetyNetDeviceId: "net-a", action: "RAISE", idempotencyKey: "runtime-key",
    expectedBootId: session.bootId, expectedSessionId: session.id, expectedGeneration: session.generation });

  test("motor runtime: disabled configuration creates no runtime and routes still return 503", async () => {
    const prepared = await fixture(); await prepared.close();
    assert.equal(await createMotorSimulationRuntime({ nodeEnvironment: "production" }), null);
    await withApi(null, async request => {
      const response = await request(`${base}/status?safetyNetDeviceId=net-a`);
      assert.equal(response.status, 503); assert.equal(response.body.code, "MOTOR_STORAGE_NOT_CONFIGURED");
    });
  });
  test("motor runtime: explicit configuration exposes default router with real Clerk verification and SQL grants", async () => {
    const runtime = await fixture();
    await withApi(runtime, async request => {
      const status = await request(`${base}/status?safetyNetDeviceId=net-a`);
      assert.equal(status.status, 200, JSON.stringify(status.body));
      assert.equal(status.body.control.owner, "NONE");
      assert.equal(status.body.control.physicalPosition, "UNKNOWN");
      assert.equal(status.body.control.physicallyStationary, null);
      assert.equal(status.body.physicalConfirmation, false);
      const list = await request(`${base}/commands?safetyNetDeviceId=net-a`);
      assert.equal(list.status, 200);
      assert.deepEqual(list.body.commands, []);
    });
  });
  test("motor runtime: configured API creates and replays only simulated commands after explicit private acquisition", async () => {
    const runtime = await fixture(), session = await acquire(runtime);
    await withApi(runtime, async request => {
      const created = await request(`${base}/commands`, intent(session));
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal(created.body.receipt.simulationOnly, true);
      assert.equal(created.body.receipt.physicalConfirmation, false);
      assert.equal(created.body.receipt.simulatedOutcome, "UNKNOWN");
      const replay = await request(`${base}/commands`, intent(session));
      assert.equal(replay.status, 200); assert.equal(replay.body.replayed, true);
      assert.deepEqual(replay.body.receipt, created.body.receipt);
    });
  });
  test("motor runtime: anonymous, expired, forged, wrong-issuer and unauthorized-party JWTs fail", async () => {
    const runtime = await fixture();
    await withApi(runtime, async request => {
      for (const jwt of [null, token({ exp: 1 }), token({}, true),
        token({ iss: "https://wrong.clerk.accounts.dev" }), token({ azp: "https://evil.invalid" })]) {
        const response = await request(`${base}/status?safetyNetDeviceId=net-a`, undefined, jwt);
        assert.ok([401, 403].includes(response.status), JSON.stringify(response));
      }
    });
  });
  test("motor runtime: unapproved subjects and revoked actual grants cannot access existing commands or receipts", async () => {
    const runtime = await fixture(), session = await acquire(runtime);
    await withApi(runtime, async request => {
      assert.equal((await request(`${base}/commands`, intent(session))).status, 201);
      assert.equal((await request(`${base}/status?safetyNetDeviceId=net-a`, undefined,
        token({ sub: "not-approved" }))).status, 403);
      await admin().query("UPDATE scoped_access_grants SET revoked_at=now()");
      const response = await request(`${base}/commands`, intent(session));
      assert.equal(response.status, 403);
      assert.equal((await admin().query("SELECT count(*)::int AS n FROM motor_commands")).rows[0].n, 1);
    });
  });
  test("motor runtime: real Member grant may read but cannot issue commands", async () => {
    const runtime = await fixture();
    await admin().query(`INSERT INTO users(id,name,email,role)
      VALUES('runtime-member','Synthetic Member','member@example.invalid','Member') ON CONFLICT DO NOTHING;
      UPDATE scoped_access_grants SET user_id='runtime-member'`);
    await withApi(runtime, async request => {
      assert.equal((await request(`${base}/status?safetyNetDeviceId=net-a`)).status, 200);
      const response = await request(`${base}/commands`, { safetyNetDeviceId: "net-a", action: "STOP",
        idempotencyKey: "stop", expectedBootId: null, expectedSessionId: null, expectedGeneration: null });
      assert.equal(response.status, 403);
    });
  });
  test("motor runtime: matching real Pi association required; enrollment alone never authorizes it", async () => {
    const runtime = await fixture(s => ({ ...s, associations: [{ safetyNetDeviceId: "net-a", piDeviceId: "pi-b" }] }));
    await withApi(runtime, async request => {
      const response = await request(`${base}/status?safetyNetDeviceId=net-a`);
      assert.equal(response.status, 409); assert.equal(response.body.code, "DEVICE_ASSOCIATIONS_REQUIRED");
      assert.equal((await request(`${base}/status?safetyNetDeviceId=net-b`)).status, 403);
    });
  });
  test("motor runtime: source grant revocation overrides development legacy fallback", async () => {
    const runtime = await fixture();
    await admin().query(`INSERT INTO user_access_grants(clerk_subject,user_id,pool_scope)
      VALUES('runtime-subject','owner-a',$1)`, [scope.poolScope]);
    await admin().query("UPDATE scoped_access_grants SET revoked_at=now()");
    await withApi(runtime, async request => assert.equal(
      (await request(`${base}/status?safetyNetDeviceId=net-a`)).status, 403));
  });
  test("motor runtime: poisoned operational environment cannot redirect the private pool", async () => {
    const prepared = await fixture(); await prepared.close();
    const poison = { DATABASE_URL: "postgresql://fake:fake@invalid.invalid/forbidden",
      PGHOST: "invalid.invalid", PGDATABASE: "forbidden", PGUSER: "forbidden", PGPASSWORD: "fake",
      PGSSLMODE: "require", PGOPTIONS: "-c search_path=forbidden" };
    // The runner established absence of all operational variables before tests.
    for (const key of Object.keys(poison)) assert.equal(process.env[key], undefined);
    Object.assign(process.env, poison);
    try {
      const runtime = await createMotorSimulationRuntime(configuration()); registerRepository(runtime);
      await withApi(runtime, async request => assert.equal(
        (await request(`${base}/status?safetyNetDeviceId=net-a`)).status, 200));
    } finally { for (const key of Object.keys(poison)) delete process.env[key]; }
  });
  test("motor runtime: production, deployment, missing opt-in and arbitrary targets are refused", async () => {
    for (const change of [
      { nodeEnvironment: "production" }, { deployed: true }, { mode: undefined },
      { configurationFile: "/tmp/arbitrary/runtime.json" }, { configurationFile: "postgresql://invalid.invalid/db" },
      { publishableKey: publicKey.replace("pk_test_", "pk_live_") },
    ]) await assert.rejects(() => createMotorSimulationRuntime(configuration(change)));
  });
  test("motor runtime: non-private config and externally targeted manifests fail before pool construction", async () => {
    const prepared = await fixture(); await prepared.close();
    await chmod(file, 0o644);
    try { await assert.rejects(() => createMotorSimulationRuntime(configuration())); }
    finally { await chmod(file, 0o600); }
    const path = join(config.root, "target.json"), original = await readFile(path, "utf8");
    try {
      await writeFile(path, JSON.stringify({ ...JSON.parse(original), host: "localhost" }));
      await assert.rejects(() => createMotorSimulationRuntime(configuration()));
    } finally { await writeFile(path, original); }
  });
  test("motor runtime: invalid limits and duplicate enrollment cannot start an executor", async () => {
    const prepared = await fixture(); await prepared.close();
    for (const edit of [
      s => ({ ...s, simulationLimits: null }),
      s => ({ ...s, storageLimits: { ...s.storageLimits, operationMs: 999999 } }),
      s => ({ ...s, associations: [...s.associations, ...s.associations] }),
    ]) {
      await writeFile(file, JSON.stringify(edit(settings())));
      await assert.rejects(() => createMotorSimulationRuntime(configuration()));
    }
  });
  test("motor runtime: restart fences execution without acquiring a session or rewriting the original receipt", async () => {
    const first = await fixture(), session = await acquire(first);
    let original;
    await withApi(first, async request => {
      const response = await request(`${base}/commands`, intent(session));
      assert.equal(response.status, 201); original = response.body.receipt;
    });
    const successor = await createMotorSimulationRuntime(configuration());
    registerRepository(successor);
    await withApi(successor, async request => {
      const status = await request(`${base}/status?safetyNetDeviceId=net-a`);
      assert.equal(status.status, 200);
      assert.equal(status.body.control.storageFenced, true);
      assert.equal(status.body.control.simulatedUartOutputs, "DISABLED");
      assert.equal(status.body.physicalConfirmation, false);
      const replay = await request(`${base}/commands`, intent(session));
      assert.equal(replay.status, 200); assert.deepEqual(replay.body.receipt, original);
      const newCommand = await request(`${base}/commands`, { ...intent(session), idempotencyKey: "after-restart" });
      assert.equal(newCommand.status, 409);
      assert.equal(newCommand.body.code, "CONTROL_REACQUISITION_REQUIRED");
      assert.equal((await admin().query("SELECT count(*)::int AS n FROM motor_commands")).rows[0].n, 1);
    });
  });
  test("motor runtime: actual grant revocation during device-lock wait prevents committed receipt replay", async () => {
    const runtime = await fixture(), session = await acquire(runtime);
    await withApi(runtime, async request => {
      const made = await request(`${base}/commands`, intent(session));
      assert.equal(made.status, 201);
      let enter, release, queued, timer;
      const entered = new Promise(resolve => { enter = resolve; });
      const gate = new Promise(resolve => { release = resolve; });
      const waiting = new Promise(resolve => { queued = resolve; });
      const actual = runtime.repository.withDevice.bind(runtime.repository);
      const held = actual({ ...scope, safetyNetDeviceId: "net-a" }, "NORMAL", async tx => {
        enter(); await gate; tx.skipCommit();
      });
      await entered;
      // Observe admission to the real queue, without replacing auth or SQL.
      runtime.repository.withDevice = (...args) => {
        const result = actual(...args); queued(); return result;
      };
      try {
        const pending = request(`${base}/commands`, intent(session));
        await Promise.race([waiting, new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("HTTP replay did not reach device queue")), 2000);
        })]);
        clearTimeout(timer);
        await admin().query("UPDATE scoped_access_grants SET revoked_at=now()");
        release(); await held;
        const rejected = await pending;
        assert.equal(rejected.status, 403); assert.equal(rejected.body.code, "ACCESS_DENIED");
        assert.equal((await admin().query("SELECT count(*)::int AS n FROM motor_commands")).rows[0].n, 1);
      } finally { clearTimeout(timer); release(); await held; runtime.repository.withDevice = actual; }
    });
  });
  test("motor runtime: closing configuration denies further requests and cannot reenable execution", async () => {
    const runtime = await fixture();
    await withApi(runtime, async request => {
      assert.equal((await request(`${base}/status?safetyNetDeviceId=net-a`)).status, 200);
      await Promise.all([runtime.close(), runtime.close()]);
      const response = await request(`${base}/status?safetyNetDeviceId=net-a`);
      assert.equal(response.status, 503);
      assert.equal(response.body.code, "AUTH_UNAVAILABLE");
    });
  });
  test("motor runtime: isolated API refuses legacy DB routes, telemetry ingestion and device execution endpoints", async () => {
    const runtime = await fixture();
    await withApi(runtime, async request => {
      for (const [path, body] of [
        ["/api/pool/status"], ["/api/alerts"], ["/api/pool/sensor-readings", {}],
        ["/api/pool/esp32-telemetry", {}], ["/api/pool/devices/net-a/safety-net-actions", { action: "RAISE" }],
      ]) {
        const response = await request(path, body);
        assert.equal(response.status, 503);
        assert.equal(response.body.code, "SIMULATION_ONLY_RUNTIME");
      }
      for (const path of ["/sessions", "/device-events", "/uart", "/ble", "/execute"]) {
        const response = await request(`${base}${path}`, {});
        assert.equal(response.status, 403);
      }
      assert.equal((await admin().query("SELECT count(*)::int AS n FROM motor_commands")).rows[0].n, 0);
    });
  });
}
