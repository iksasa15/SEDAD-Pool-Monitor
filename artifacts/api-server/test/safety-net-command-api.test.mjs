/** Registered ONLY by the guarded, socket-only disposable Stage 4 runner.
 * Real HTTP/middleware/service/repository/SQL; synthetic verified-session and
 * current-grant provider, never Clerk network calls or operational app startup. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import express from "express";
import { createSafetyNetCommandRouter, motorJsonError } from "../src/routes/safety-net-commands.ts";
import { userAuthorization, LEGACY_POOL_SCOPE } from "../src/middleware/user-authorization.ts";
import { bindMotorApiAccess } from "../src/services/motors/api/access.ts";
import { SafetyNetApiService, motorApiError } from "../src/services/motors/api/service.ts";
import { verifiedGrantIdentity } from "../src/services/grant-identity.ts";
import { PostgresMotorRepository } from "../src/repositories/motors/postgres-motor-repository.ts";
import { SimulatedMotorCommandService } from "../src/services/motors/simulated-backend/command-service.ts";
import {
  CreateSafetyNetCommandResponse, GetSafetyNetCommandResponse, GetSafetyNetCommandHistoryResponse,
  ListSafetyNetCommandsResponse, GetSafetyNetControlStatusResponse,
} from "../../../lib/api-zod/src/generated/api.ts";

const base = "/api/pool/safety-net";
const scope = { environment: "synthetic", poolScope: LEGACY_POOL_SCOPE };
const associations = [{ ...scope, safetyNetDeviceId: "net-a", piDeviceId: "pi-a" }];
const limits = { sessionMs: 100, heartbeatMs: 20, grantMs: 10, maxRecords: 500 };
const flags = body => {
  assert.equal(body.simulationOnly, true);
  assert.equal(body.physicalConfirmation, false);
  if (body.control) {
    assert.equal(body.control.physicalPosition, "UNKNOWN");
    assert.equal(body.control.physicallyStationary, null);
    assert.equal(body.control.simulationOnly, true);
  }
};
async function associationRows(client, target) {
  const rows = await client.query(`SELECT a.pi_device_id
    FROM pi_device_associations a
    JOIN pool_devices p ON p.id=a.pi_device_id AND p.type='Raspberry Pi'
    JOIN pool_devices n ON n.id=a.safety_net_device_id AND n.type='Safety Net'
    JOIN pool_devices c ON c.id=a.camera_device_id AND c.type='Camera'
    WHERE a.safety_net_device_id=$1`, [target.safetyNetDeviceId]);
  return rows.rows.map(row => ({ ...target, piDeviceId: row.pi_device_id }));
}
export function registerSafetyNetCommandApiTests({ writer, admin, options, registerRepository }) {
  let epoch = 0;
  async function fixture(overrides = {}) {
    const repository = new PostgresMotorRepository(writer(), {
      ...options(`api-epoch-${++epoch}`), scope,
    });
    registerRepository(repository);
    await repository.start();
    // Private simulation setup only. There is NO HTTP session/control/device
    // endpoint, and these device contexts are never passed through the router.
    const device = Object.freeze({});
    const setup = new SimulatedMotorCommandService({
      scope, associations, limits, commandTtlMs: 8, clock: () => 0, repository,
      authorization: { verify: async context => context === device
        ? { ...scope, kind: "DEVICE", id: "pi-a" } : null },
    });
    const session = await setup.openSession(device, "net-a", { sessionId: "api-session", bootId: "api-boot" });
    const config = {
      subject: "synthetic-subject", issuer: "https://synthetic.invalid", environment: "development",
      principal: { userId: "owner-a", name: "Synthetic", role: "Owner", poolScope: LEGACY_POOL_SCOPE },
      current: true, bind: true, projection: null, checks: 0, denyAt: Infinity, ...overrides,
    };
    const publicKey = `pk_test_${Buffer.from("synthetic.invalid$").toString("base64")}`;
    const currentPrincipal = async identity => {
      config.checks++;
      if (!config.current || config.checks >= config.denyAt ||
          identity.subject !== config.subject || identity.issuer !== config.issuer ||
          identity.environment !== config.environment) return null;
      return config.principal ? { ...config.principal } : null;
    };
    const service = new SafetyNetApiService({
      scope, sessionEnvironment: "development", associations,
      repository, limits, commandTtlMs: 8, clock: () => 0, currentPrincipal,
      currentAssociations: async target => {
        if (config.projection) return config.projection;
        // Actual existing association mechanism and source-defined types. No
        // pool_devices.type -> pool ownership inference; scoped enrollment above.
        return associationRows(admin(), target);
      },
    });
    async function withApi(work, selectedService = service) {
      const app = express();
      app.use(express.json());
      app.use(motorJsonError);
      app.use("/api", userAuthorization({
        subject: () => config.subject,
        findPrincipal: async (subject, req) => {
          const identity = verifiedGrantIdentity(subject, config.issuer, publicKey, false);
          const principal = identity && await currentPrincipal(identity);
          req.res.locals.motorApiAccess = principal && config.bind
            ? bindMotorApiAccess(identity, principal) : null;
          return principal;
        },
      }), (req, res, next) => {
        const send = res.json.bind(res);
        res.json = body => {
          if (config.dropCreatedResponse && req.method === "POST" && res.statusCode === 201) {
            config.dropCreatedResponse = false;
            config.lostReceipt = structuredClone(body.receipt);
            res.socket.destroy(); // AFTER service commit, BEFORE response delivery.
            return res;
          }
          return send(body);
        };
        next();
      }, createSafetyNetCommandRouter(selectedService));
      app.use((error, _req, res, _next) => {
        const mapped = motorApiError(error);
        res.status(mapped.status).json(mapped.body);
      });
      const server = createServer(app);
      await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
      // Local owned server ONLY. global fetch remains forbidden by Stage 4.
      const request = (path, body, method = body === undefined ? "GET" : "POST") =>
        new Promise((resolve, reject) => {
          const text = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
          const req = httpRequest({ host: "127.0.0.1", port: server.address().port,
            path, method, headers: { "Content-Type": "application/json" } }, response => {
            let data = "";
            response.setEncoding("utf8");
            response.on("data", chunk => { data += chunk; });
            response.on("end", () => {
              try { resolve({ status: response.statusCode, body: JSON.parse(data) }); }
              catch (error) { reject(error); }
            });
          });
          req.on("error", reject);
          req.setTimeout(5000, () => req.destroy(new Error("Owned HTTP request timeout")));
          req.end(text);
        });
      try { await work(request); }
      finally {
        server.closeAllConnections();
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      }
    }
    const intent = (action = "RAISE", key = "api-key") => ({
      safetyNetDeviceId: "net-a", action, idempotencyKey: key,
      expectedBootId: action === "STOP" ? null : session.bootId,
      expectedSessionId: action === "STOP" ? null : session.id,
      expectedGeneration: action === "STOP" ? null : session.generation,
    });
    return { repository, config, service, setup, device, session, withApi, intent };
  }
  const snapshot = async () => {
    const result = {};
    for (const table of ["motor_control_states", "motor_control_sessions", "motor_commands", "motor_command_events"])
      result[table] = (await admin().query(`SELECT * FROM ${table} ORDER BY 1,2,3,4`)).rows;
    return result;
  };

  test("motor API: authorized creation, details, list, status and separate history use generated contracts", async () => {
    const f = await fixture();
    await f.withApi(async request => {
      const made = await request(`${base}/commands`, f.intent());
      assert.equal(made.status, 201);
      CreateSafetyNetCommandResponse.parse(made.body); flags(made.body);
      const id = made.body.receipt.id;
      for (const [path, schema] of [
        [`commands/${id}?safetyNetDeviceId=net-a`, GetSafetyNetCommandResponse],
        ["commands?safetyNetDeviceId=net-a", ListSafetyNetCommandsResponse],
        ["status?safetyNetDeviceId=net-a", GetSafetyNetControlStatusResponse],
        [`commands/${id}/history?safetyNetDeviceId=net-a`, GetSafetyNetCommandHistoryResponse],
      ]) {
        const response = await request(`${base}/${path}`);
        assert.equal(response.status, 200);
        schema.parse(response.body); flags(response.body);
        for (const field of ["actor", "issuer", "subject", "internalUserId", "deliveryId"])
          assert.equal(JSON.stringify(response.body).includes(`"${field}"`), false);
      }
      const history = await request(`${base}/commands/${id}/history?safetyNetDeviceId=net-a`);
      assert.equal(history.body.events[0].kind, "CREATED");
      assert.equal(history.body.events[0].commandId, id);
      assert.equal(made.body.receipt.status, "PENDING");
      assert.equal(made.body.receipt.simulatedOutcome, "UNKNOWN");
    });
    const persisted = await admin().query("SELECT payload->'actor' AS actor FROM motor_commands");
    assert.equal(persisted.rows[0].actor.id, "owner-a");
    assert.equal(persisted.rows[0].actor.kind, "USER");
  });
  test("motor API: unconfigured application routes return explicit 503, never empty success", async () => {
    const f = await fixture();
    await f.withApi(async request => {
      for (const [path, body] of [["commands", f.intent()], ["commands?safetyNetDeviceId=net-a"],
        ["status?safetyNetDeviceId=net-a"], ["commands/missing?safetyNetDeviceId=net-a"],
        ["commands/missing/history?safetyNetDeviceId=net-a"]]) {
        const response = await request(`${base}/${path}`, body);
        assert.equal(response.status, 503);
        assert.equal(response.body.code, "MOTOR_STORAGE_NOT_CONFIGURED");
      }
    }, new SafetyNetApiService());
  });
  for (const [name, overrides, status] of [
    ["unauthenticated", { subject: null }, 401],
    ["unapproved", { principal: null }, 403],
    ["unrecognized role", { principal: { userId: "owner-a", role: "Guest", poolScope: LEGACY_POOL_SCOPE } }, 403],
    ["cross-pool", { principal: { userId: "owner-a", role: "Owner", poolScope: "other-pool" } }, 403],
    ["wrong issuer", { issuer: "https://wrong.invalid" }, 403],
    ["unbound provenance", { bind: false }, 401],
  ]) {
    test(`motor API: ${name} denied before command access`, async () => {
      const f = await fixture(overrides);
      const before = await snapshot();
      await f.withApi(async request => {
        const response = await request(`${base}/commands`, f.intent());
        assert.equal(response.status, status);
      });
      assert.deepEqual(await snapshot(), before);
    });
  }
  test("motor API: Member can read but cannot command; Admin follows existing Owner command policy", async () => {
    const f = await fixture();
    await f.withApi(async request => {
      f.config.principal.role = "Member";
      assert.equal((await request(`${base}/status?safetyNetDeviceId=net-a`)).status, 200);
      assert.equal((await request(`${base}/commands`, f.intent())).status, 403);
      f.config.principal.role = "Admin";
      assert.equal((await request(`${base}/commands`, f.intent())).status, 201);
    });
  });
  test("motor API: another Safety Net and another net's command/history are inaccessible", async () => {
    const f = await fixture();
    await f.withApi(async request => {
      const made = await request(`${base}/commands`, f.intent());
      const id = made.body.receipt.id;
      assert.equal((await request(`${base}/commands`, { ...f.intent(), safetyNetDeviceId: "net-b" })).status, 403);
      for (const suffix of ["", "/history"])
        assert.equal((await request(`${base}/commands/${id}${suffix}?safetyNetDeviceId=net-b`)).status, 403);
      assert.equal((await request(`${base}/commands/missing?safetyNetDeviceId=net-a`)).status, 404);
    });
  });
  for (const [name, projection] of [
    ["missing", []], ["ambiguous", [associations[0], associations[0]]],
    ["mismatched Pi", [{ ...associations[0], piDeviceId: "pi-b" }]],
    ["mismatched pool", [{ ...associations[0], poolScope: "other-pool" }]],
  ]) {
    test(`motor API: ${name} current association denied without writes`, async () => {
      const f = await fixture({ projection });
      const before = await snapshot();
      await f.withApi(async request => assert.equal(
        (await request(`${base}/commands`, f.intent())).status, 409));
      assert.deepEqual(await snapshot(), before);
    });
  }
  test("motor API: current association revocation denies historical receipt replay", async () => {
    const f = await fixture();
    await f.withApi(async request => {
      assert.equal((await request(`${base}/commands`, f.intent())).status, 201);
      // Stage 4 deliberately makes prerequisites immutable, even to fixture
      // SQL UPDATE/DELETE. Do NOT disable that protection to fake revocation.
      // Model the trusted provider's post-revocation view explicitly instead.
      f.config.projection = [];
      const before = await snapshot();
      const response = await request(`${base}/commands`, f.intent());
      assert.equal(response.status, 409);
      assert.equal(response.body.code, "DEVICE_ASSOCIATIONS_REQUIRED");
      assert.deepEqual(await snapshot(), before);
    });
  });
  test("motor API: wrong source-defined device type is not an association", async () => {
    const f = await fixture();
    const client = await admin().connect();
    await client.query("BEGIN");
    try {
      // New test-owned prerequisites, never alter or disable the frozen ones.
      await client.query(`INSERT INTO pool_devices(id,name,type,status,last_seen) VALUES
        ('wrong-pi','Wrong Pi','Camera','Online',now()),
        ('wrong-net','Wrong Net','Safety Net','Online',now()),
        ('wrong-camera','Camera','Camera','Offline',now());
        INSERT INTO pi_device_associations VALUES('wrong-pi','wrong-camera','wrong-net');`);
      assert.equal((await client.query(
        "SELECT count(*)::int AS n FROM pi_device_associations WHERE pi_device_id='wrong-pi'")).rows[0].n, 1);
      const wrong = new SafetyNetApiService({ ...f.service.options,
        associations: [{ ...scope, safetyNetDeviceId: "wrong-net", piDeviceId: "wrong-pi" }],
        currentAssociations: target => associationRows(client, target) });
      await f.withApi(async request => assert.equal((await request(`${base}/commands`,
        { ...f.intent(), safetyNetDeviceId: "wrong-net" })).status, 409), wrong);
    } finally { await client.query("ROLLBACK"); client.release(); }
  });
  test("motor API: malformed commands, unexpected actor/scope/Pi fields and uint64 overflow are rejected", async () => {
    const f = await fixture();
    const before = await snapshot();
    await f.withApi(async request => {
      for (const body of [
        {}, [], null, { ...f.intent(), action: "DEPLOY" }, { ...f.intent(), action: "raise" },
        { ...f.intent(), actor: { id: "owner-b" } }, { ...f.intent(), role: "Admin" },
        { ...f.intent(), poolScope: "other-pool" }, { ...f.intent(), piDeviceId: "pi-b" },
        { ...f.intent(), environment: "production" }, { ...f.intent(), expectedGeneration: "18446744073709551616" },
        { ...f.intent(), expectedGeneration: "01" }, { ...f.intent(), expectedGeneration: 1 },
        { ...f.intent(), expectedSessionId: null }, { ...f.intent("STOP"), expectedBootId: "bad" },
        { ...f.intent(), idempotencyKey: "" }, { ...f.intent(), idempotencyKey: "bad\n" },
        { ...f.intent(), expectedGeneration: "1\n" },
      ]) assert.equal((await request(`${base}/commands`, body)).status, 400, JSON.stringify(body));
      assert.equal((await request(`${base}/commands`, '{"broken":')).status, 400);
      assert.equal((await request(`${base}/commands?safetyNetDeviceId=net-a`, f.intent())).status, 400);
      assert.equal((await request(`${base}/status?safetyNetDeviceId=net-a&poolScope=other`)).status, 400);
      assert.equal((await request(`${base}/status`)).status, 400);
      assert.equal((await request(`${base}/status?safetyNetDeviceId=net-a%0A`)).status, 400);
      assert.equal((await request(`${base}/commands/bad%2Fid?safetyNetDeviceId=net-a`)).status, 400);
      assert.equal((await request(`${base}/commands/%ZZ?safetyNetDeviceId=net-a`)).status, 400);
    });
    assert.deepEqual(await snapshot(), before);
  });
  test("motor API: identical retry replays immutable receipt without writes and rejects conflicting keys", async () => {
    const f = await fixture();
    await f.withApi(async request => {
      const lostResponse = await request(`${base}/commands`, f.intent());
      assert.equal(lostResponse.status, 201);
      const before = await snapshot();
      const retry = await request(`${base}/commands`, f.intent());
      assert.equal(retry.status, 200); assert.equal(retry.body.replayed, true);
      assert.deepEqual(retry.body.receipt, lostResponse.body.receipt);
      assert.deepEqual(await snapshot(), before);
      const conflict = await request(`${base}/commands`, f.intent("LOWER"));
      assert.equal(conflict.status, 409); assert.equal(conflict.body.code, "IDEMPOTENCY_CONFLICT");
      assert.deepEqual(await snapshot(), before);
    });
  });
  test("motor API: response socket loss after commit permits exact authorized replay without another write", async () => {
    const f = await fixture({ dropCreatedResponse: true });
    await f.withApi(async request => {
      await assert.rejects(() => request(`${base}/commands`, f.intent()),
        error => error.code === "ECONNRESET");
      assert.equal((await admin().query("SELECT count(*)::int AS n FROM motor_commands")).rows[0].n, 1);
      const before = await snapshot();
      const retry = await request(`${base}/commands`, f.intent());
      assert.equal(retry.status, 200); assert.equal(retry.body.replayed, true);
      assert.deepEqual(retry.body.receipt, f.config.lostReceipt);
      assert.deepEqual(await snapshot(), before);
    });
  });
  test("motor API: stale expected session, boot or generation cannot create a movement", async () => {
    const f = await fixture();
    const before = await snapshot();
    await f.withApi(async request => {
      for (const [field, value] of [["expectedSessionId", "old-session"],
        ["expectedBootId", "old-boot"], ["expectedGeneration", "99"]]) {
        const response = await request(`${base}/commands`, { ...f.intent(), [field]: value });
        assert.equal(response.status, 409); assert.equal(response.body.code, "STALE_CONTROL_CONTEXT");
      }
    });
    assert.deepEqual(await snapshot(), before);
  });
  test("motor API: receipt replay after later state change never overwrites current command", async () => {
    const f = await fixture();
    await f.withApi(async request => {
      const first = await request(`${base}/commands`, f.intent());
      const stop = await request(`${base}/commands`, f.intent("STOP", "stop-a"));
      assert.equal(stop.status, 201); assert.equal(stop.body.receipt.status, "CONFIRMED"); flags(stop.body);
      const before = await snapshot();
      const replay = await request(`${base}/commands`, f.intent());
      assert.deepEqual(replay.body.receipt, first.body.receipt);
      assert.deepEqual(await snapshot(), before);
      const current = await request(`${base}/commands/${first.body.receipt.id}?safetyNetDeviceId=net-a`);
      assert.equal(current.body.command.status, "FAILED");
      flags(current.body);
    });
  });
  test("motor API: revoked grant cannot replay or read an existing command/history", async () => {
    const f = await fixture();
    await f.withApi(async request => {
      const first = await request(`${base}/commands`, f.intent());
      const before = await snapshot();
      f.config.current = false;
      assert.equal((await request(`${base}/commands`, f.intent())).status, 403);
      for (const suffix of ["", "/history"])
        assert.equal((await request(`${base}/commands/${first.body.receipt.id}${suffix}?safetyNetDeviceId=net-a`)).status, 403);
      assert.deepEqual(await snapshot(), before);
    });
  });
  test("motor API: revocation between initial check and locked receipt lookup is denied", async () => {
    const f = await fixture();
    await f.withApi(async request => {
      assert.equal((await request(`${base}/commands`, f.intent())).status, 201);
      const before = await snapshot();
      f.config.denyAt = f.config.checks + 3; // middleware + initial + inside lock
      assert.equal((await request(`${base}/commands`, f.intent())).status, 403);
      assert.deepEqual(await snapshot(), before);
    });
  });
  test("motor API: concurrent identical requests commit once; concurrent movement rejects the second", async () => {
    const f = await fixture();
    await f.withApi(async request => {
      const replies = await Promise.all([request(`${base}/commands`, f.intent()), request(`${base}/commands`, f.intent())]);
      assert.deepEqual(replies.map(x => x.status).sort(), [200, 201]);
      assert.deepEqual(replies[0].body.receipt, replies[1].body.receipt);
      assert.equal((await admin().query("SELECT count(*)::int AS n FROM motor_commands")).rows[0].n, 1);
      const busy = await request(`${base}/commands`, f.intent("LOWER", "other"));
      assert.equal(busy.status, 409); assert.equal(busy.body.code, "MOVEMENT_BUSY");
    });
  });
  test("motor API: concurrent RAISE/LOWER requests admit one movement only", async () => {
    const f = await fixture();
    await f.withApi(async request => {
      const replies = await Promise.all([request(`${base}/commands`, f.intent()),
        request(`${base}/commands`, f.intent("LOWER", "lower"))]);
      assert.deepEqual(replies.map(x => x.status).sort(), [201, 409]);
      assert.equal(replies.find(x => x.status === 409).body.code, "MOVEMENT_BUSY");
    });
  });
  test("motor API: STOP retains service queue priority and never confirms physical rest", async () => {
    const f = await fixture();
    let enter, release, queued, timer;
    const entered = new Promise(resolve => { enter = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const bothQueued = new Promise(resolve => { queued = resolve; });
    let count = 0;
    const held = f.repository.withDevice({ ...scope, safetyNetDeviceId: "net-a" }, "NORMAL", async tx => {
      enter(); await gate; tx.skipCommit();
    });
    await entered;
    const observed = new SafetyNetApiService({ ...f.service.options, repository: {
      withDevice(target, priority, work) {
        const pending = f.repository.withDevice(target, priority, work);
        if (++count === 2) queued();
        return pending;
      },
    } });
    try {
      await f.withApi(async request => {
        const pending = Promise.all([request(`${base}/commands`, f.intent()),
          request(`${base}/commands`, f.intent("STOP", "priority-stop"))]);
        await Promise.race([bothQueued, new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Both HTTP operations must reach the actual queue")), 2000);
        })]);
        clearTimeout(timer); release(); await held;
        const results = await pending;
        assert.equal(results[0].status, 409);
        assert.equal(results[1].status, 201);
        assert.equal(results[1].body.receipt.action, "STOP");
        assert.equal(results[1].body.receipt.simulatedOutcome, "OUTPUTS_DISABLED");
        const status = await request(`${base}/status?safetyNetDeviceId=net-a`);
        flags(status.body);
        assert.equal(status.body.control.simulatedUartOutputs, "DISABLED");
        const list = await request(`${base}/commands?safetyNetDeviceId=net-a`);
        assert.equal(list.body.commands.some(c => c.status === "PENDING"), false);
      }, observed);
    } finally { clearTimeout(timer); release(); await held; }
  });
  test("motor API: BLE ownership refuses movement and UART STOP without changing owner", async () => {
    const f = await fixture();
    await f.setup.signal(f.device, "net-a", { kind: "bleConnect" });
    await f.withApi(async request => {
      for (const action of ["RAISE", "LOWER", "STOP"]) {
        const response = await request(`${base}/commands`, f.intent(action, `ble-${action}`));
        assert.equal(response.status, 409);
        assert.equal(response.body.code, "BLE_OWNS_CONTROL");
      }
      const response = await request(`${base}/status?safetyNetDeviceId=net-a`);
      assert.equal(response.body.control.owner, "BLE"); flags(response.body);
    });
  });
  test("motor API: lost association during lock wait denies even an identical receipt replay", async () => {
    const f = await fixture();
    await f.withApi(async request => {
      assert.equal((await request(`${base}/commands`, f.intent())).status, 201);
      const count = f.config.checks;
      // Initial association check succeeds, then locked auth projection changes.
      const old = f.service.options.currentAssociations;
      let checks = 0;
      const deniedService = new SafetyNetApiService({ ...f.service.options,
        currentAssociations: async target => ++checks === 1 ? old(target) : [] });
      await f.withApi(async retry => assert.equal(
        (await retry(`${base}/commands`, f.intent())).status, 403), deniedService);
      assert.ok(f.config.checks > count);
    });
  });
  test("motor API: stored actor JSON is not a verified HTTP context; production composition is refused", async () => {
    const f = await fixture();
    await assert.rejects(() => f.service.status(async () => ({
      identity: { subject: "synthetic-subject", issuer: "https://synthetic.invalid", environment: "development" },
      principal: f.config.principal,
    }), "net-a"), error => error.status === 401);
    assert.throws(() => new SafetyNetApiService({ ...f.service.options, scope: { ...scope, environment: "production" } }),
      /EXPLICIT_SYNTHETIC_COMPOSITION_REQUIRED/);
    assert.throws(() => new SafetyNetApiService({ ...f.service.options, sessionEnvironment: "production" }),
      /EXPLICIT_SYNTHETIC_COMPOSITION_REQUIRED/);
    const mapped = motorApiError(new Error("Synthetic credential-like DB exception must not leak"));
    assert.equal(mapped.status, 503);
    assert.equal(JSON.stringify(mapped).includes("credential-like"), false);
  });
}
