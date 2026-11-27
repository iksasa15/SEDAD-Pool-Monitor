/** Registered only inside the existing private PostgreSQL runner. No app startup. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import { createSensorIncidentRouter } from "../src/routes/sensor-incidents.ts";
import { userAuthorization } from "../src/middleware/user-authorization.ts";
import { verifiedGrantIdentity } from "../src/services/grant-identity.ts";
import { bindSensorIncidentAccess } from "../src/services/alarms/sensor-incident-access.ts";
import { SensorIncidentService, sensorIncidentError } from "../src/services/alarms/sensor-incidents.ts";
import { PostgresAlarmRepository, AlarmPostgresUnavailable } from "../src/repositories/alarms/postgres-alarm-repository.ts";
import { AlarmPersistenceError } from "../src/services/alarms/persistence-types.ts";
import { AlarmIncidentActionError } from "../src/repositories/alarms/incident-action.ts";

/** Test-owned verified-session provider; mounts actual middleware/services/router. */
export async function withSyntheticIncidentApi({ pool, options }, overrides, work) {
  const issuer = "https://synthetic.invalid";
  // Deliberately fake PUBLIC test key for issuer-format validation, not credentials.
  const publicKey = `pk_test_${Buffer.from("synthetic.invalid$").toString("base64")}`;
  const principal = { userId: "synthetic-user", name: "Synthetic", role: "Member",
    poolScope: "sedad-existing-pool" };
    const config = { subject: "synthetic-subject", issuer, principal: { ...principal },
      bind: true, explicitPermission: true, middlewarePermission: true, allowed: true,
      stores: 0, now: 200, ...overrides };
    const service = new SensorIncidentService({
      authorizeAction: config.explicitPermission ? async () => config.allowed : undefined,
      repository: config.noStore ? undefined : authorize => {
        config.stores++;
        const driver = { connect: async () => {
          if (config.connectionFailure) throw new Error("Synthetic SQL credential detail must not escape");
          const client = await pool.connect();
          return { release: flag => client.release(flag), query: async (sql, values) => {
            const result = await client.query(sql, values);
            if (config.corruptState && sql.includes("LEFT JOIN public.sensor_incidents"))
              result.rows = result.rows.map(row => ({ ...row, s_retired_policy_ids: ["synthetic-policy"] }));
            if (sql === "COMMIT" && config.loseCommitReply) {
              config.loseCommitReply = false; throw new Error("Synthetic lost reply");
            }
            return result;
          } };
        } };
        return new PostgresAlarmRepository(driver, {
          ...options, now: () => config.now, authorizeIncidentAction: authorize,
        });
      },
    });
    const app = express();
    app.use(express.json());
    app.use("/api", userAuthorization({
      // Synthetic verified-session provider. No JWT decoding, Clerk HTTP or app import.
      subject: () => config.subject,
      findPrincipal: async (_subject, req) => {
        const identity = verifiedGrantIdentity(config.subject, config.issuer, publicKey, false);
        if (!identity || !config.principal) return null;
        if (config.bind) req.res.locals.sensorIncidentAccess = bindSensorIncidentAccess(identity, config.principal);
        return config.principal;
      },
      authorizeSensorIncidentAction: config.middlewarePermission ? async () => config.allowed : undefined,
    }));
    app.use("/api", createSensorIncidentRouter(service));
    const server = createServer(app);
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    const request = async (path, input, method = input ? "POST" : "GET") => {
      const response = await fetch(`${url}${path}`, {
        method, redirect: "error", headers: { "Content-Type": "application/json" },
        ...(input ? { body: JSON.stringify(input) } : {}),
      });
      return { status: response.status, body: await response.json() };
    };
    try { await work(request, config); }
    finally {
      server.closeAllConnections();
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
}
export function registerSensorIncidentApiTests({ pool, repo, fixture, active, activation, options, count, readState }) {
  const issuer = "https://synthetic.invalid";
  const principal = { userId: "synthetic-user", name: "Synthetic", role: "Member",
    poolScope: "sedad-existing-pool" };
  const base = c => `/api/pool/devices/${encodeURIComponent(c.deviceId)}/sensor-rules/${encodeURIComponent(c.ruleKey)}/incidents`;
  const body = () => ({ action: "acknowledge", reason: "Synthetic response", idempotencyKey: "api-key",
    expectedStateVersion: 1, expectedIncidentVersion: 1 });
  const withApi = (overrides, work) => withSyntheticIncidentApi({ pool, options }, overrides, work);
  test("sensor API authorized listing, details, version token and history use scoped synthetic storage", async () => {
    const c = await fixture(), s = await active(c);
    await withApi({}, async request => {
      const list = await request(base(c));
      assert.equal(list.status, 200); assert.equal(list.body.records.length, 1);
      assert.equal(list.body.records[0].source, "sensor-incident");
      assert.equal(list.body.records[0].status, "Active");
      const detail = await request(`${base(c)}/${s.latestIncidentId}`);
      assert.equal(detail.status, 200); assert.equal(detail.body.stateVersion, 1);
      const history = await request(`${base(c)}/${s.latestIncidentId}/history`);
      assert.equal(history.status, 200); assert.equal(history.body.records[0].status, "Active");
      for (const response of [list, detail, history]) {
        const json = JSON.stringify(response.body);
        for (const field of ["riskScore", "safetyNetStatus", "issuer", "subject", "internalUserId"])
          assert.equal(json.includes(`"${field}"`), false);
      }
    });
  });
  test("sensor API denies unauthenticated, unapproved and cross-pool sessions before storage", async () => {
    const c = await fixture();
    for (const [config, status] of [
      [{ subject: null }, 401], [{ principal: null }, 403],
      [{ principal: { ...principal, role: "Guest" } }, 403],
      [{ principal: { ...principal, poolScope: "other-pool" } }, 403],
      [{ issuer: "https://wrong-synthetic.invalid" }, 403],
      [{ bind: false }, 401],
    ]) await withApi(config, async (request, state) => {
      assert.equal((await request(base(c))).status, status);
      assert.equal(state.stores, 0);
    });
  });
  test("sensor API refuses cross-device, cross-rule and foreign incident/cursor selectors", async () => {
    const c = await fixture(), s = await active(c), other = await fixture(), foreign = await active(other);
    await withApi({}, async request => {
      for (const path of [
        base({ ...c, deviceId: "unrelated-device" }), base({ ...c, ruleKey: "unrelated-rule" }),
        `${base(c)}/foreign-incident`, `${base(c)}/foreign-incident/history`,
        `${base(c)}?cursor=foreign-incident`,
      ]) assert.equal((await request(path)).status, 404);
      // Same opaque incident ID exists in both contexts but never crosses its K.
      assert.equal(s.latestIncidentId, foreign.latestIncidentId);
      const detail = await request(`${base(c)}/${s.latestIncidentId}`);
      assert.equal(detail.body.incident.deviceId, c.deviceId);
    });
  });
  test("sensor API rejects malformed IDs, pagination and client-owned scope/identity fields", async () => {
    const c = await fixture(), s = await active(c);
    await withApi({}, async request => {
      for (const suffix of ["%00", "%2F", "%ZZ", "a".repeat(257)])
        assert.equal((await request(`${base(c)}/${suffix}`)).status, 400);
      for (const query of ["limit=0", "limit=101", "limit=1.5", "poolScope=other-pool", "environment=production"])
        assert.equal((await request(`${base(c)}?${query}`)).status, 400);
      for (const extra of [{ actorId: "forged" }, { role: "Owner" }, { poolScope: "other-pool" },
        { deviceId: "other" }, { issuer: "https://forged.invalid" }])
        assert.equal((await request(`${base(c)}/${s.latestIncidentId}/actions`, { ...body(), ...extra })).status, 400);
      for (const patch of [{ reason: "   " }, { expectedStateVersion: 1.5 },
        { expectedIncidentVersion: 9007199254740992 }, { reason: "bad\u0000reason" }])
        assert.equal((await request(`${base(c)}/${s.latestIncidentId}/actions`, { ...body(), ...patch })).status, 400);
    });
    assert.equal(await count(c, "sensor_incident_transitions"), 1);
  });
  test("sensor API applies authorized ack/false-alarm and replays the original receipt after later changes", async () => {
    const c = await fixture(), s = await active(c);
    await withApi({}, async (request, config) => {
      const path = `${base(c)}/${s.latestIncidentId}/actions`, first = await request(path, body());
      assert.equal(first.status, 200); assert.equal(first.body.receipt.status, "Acknowledged");
      assert.equal(first.body.receipt.atMs, 200);
      assert.deepEqual((await request(path, body())).body, first.body);
      config.now = 210;
      const close = await request(path, { ...body(), action: "false-alarm", idempotencyKey: "close-key",
        expectedStateVersion: 2, expectedIncidentVersion: 2 });
      assert.equal(close.status, 200); assert.equal(close.body.receipt.status, "False alarm");
      assert.deepEqual((await request(path, body())).body, first.body);
      assert.equal((await readState(c)).latestIncident.incident.status, "False alarm");
      const closed = await readState(c), next = activation(c, closed, 220, "api-later-incident");
      await repo.withRuleTransaction(c, { state: { kind: "existing", rowVersion: 3 }, incidentVersion: 3 },
        tx => tx.writeAtomically(next));
      assert.deepEqual((await request(path, body())).body, first.body);
      const historical = await request(`${base(c)}/${s.latestIncidentId}`);
      assert.equal(historical.status, 200);
      assert.equal(historical.body.stateVersion, null);
      assert.equal(historical.body.incident.status, "False alarm");
    });
    assert.equal(await count(c, "sensor_incident_transitions"), 4);
  });
  test("sensor API action rights are absent by default even for Owner/Admin and manual-alert responders", async () => {
    const c = await fixture(), s = await active(c), path = `${base(c)}/${s.latestIncidentId}/actions`;
    for (const role of ["Owner", "Admin", "Member"]) await withApi({
      principal: { ...principal, role }, explicitPermission: false, middlewarePermission: false,
    }, async (request, config) => {
      assert.equal((await request(path, body())).status, 403);
      assert.equal(config.stores, 0);
    });
    await withApi({ explicitPermission: false }, async (request, config) => {
      assert.equal((await request(path, body())).status, 403);
      assert.equal(config.stores, 0);
    });
    assert.equal(await count(c, "sensor_incident_transitions"), 1);
  });
  test("sensor API maps expected-version, lifecycle and fingerprint conflicts to 409", async () => {
    const c = await fixture(), s = await active(c);
    await withApi({}, async request => {
      const path = `${base(c)}/${s.latestIncidentId}/actions`;
      const stale = await request(path, { ...body(), expectedStateVersion: 0 });
      assert.equal(stale.status, 409); assert.equal(stale.body.code, "VERSION_CONFLICT");
      await request(path, body());
      const changed = await request(path, { ...body(), reason: "Changed response" });
      assert.equal(changed.status, 409); assert.equal(changed.body.code, "IDEMPOTENCY_CONFLICT");
      const noOp = await request(path, { ...body(), idempotencyKey: "new-ack-key",
        expectedStateVersion: 2, expectedIncidentVersion: 2 });
      assert.equal(noOp.status, 409); assert.equal(noOp.body.code, "ACTION_CONFLICT");
      const missing = await request(`${base(c)}/missing-incident/actions`, {
        ...body(), expectedStateVersion: 2, expectedIncidentVersion: 2,
      });
      assert.equal(missing.status, 404);
    });
  });
  test("sensor API replay rechecks current authorization and never bypasses revoked access", async () => {
    const c = await fixture(), s = await active(c);
    await withApi({}, async (request, config) => {
      const path = `${base(c)}/${s.latestIncidentId}/actions`;
      assert.equal((await request(path, body())).status, 200);
      config.allowed = false;
      assert.equal((await request(path, body())).status, 403);
      config.allowed = true; config.principal = null;
      assert.equal((await request(path, body())).status, 403);
      config.subject = null;
      assert.equal((await request(path, body())).status, 401);
    });
    assert.equal(await count(c, "sensor_incident_transitions"), 2);
  });
  test("sensor API unavailable storage and corrupt state fail closed without exposing diagnostics", async () => {
    const c = await fixture(); await active(c);
    for (const overrides of [{ noStore: true }, { connectionFailure: true }])
      await withApi(overrides, async request => {
        const result = await request(base(c));
        assert.equal(result.status, 503);
        assert.equal(JSON.stringify(result).includes("credential detail"), false);
      });
    // The database now rejects this shape; corrupt only a synthetic transport
    // result to retain independent fail-closed service/codec regression coverage.
    await withApi({ corruptState: true }, async request => {
      const result = await request(base(c));
      assert.equal(result.status, 503); assert.equal(result.body.code, "INVALID_STORAGE_DATA");
    });
  });
  test("sensor API lost-response ambiguity returns 503, then an identical retry returns one receipt", async () => {
    const c = await fixture(), s = await active(c);
    await withApi({ loseCommitReply: true }, async request => {
      const path = `${base(c)}/${s.latestIncidentId}/actions`;
      const ambiguous = await request(path, body());
      assert.equal(ambiguous.status, 503); assert.equal(ambiguous.body.code, "COMMIT_OUTCOME_UNKNOWN");
      const retry = await request(path, body());
      assert.equal(retry.status, 200);
      assert.deepEqual((await request(path, body())).body, retry.body);
    });
    assert.equal(await count(c, "sensor_incident_transitions"), 2);
  });
  test("sensor service refuses forged historical actor/access snapshots", async () => {
    const c = await fixture(), s = await active(c);
    const forged = { poolScope: principal.poolScope, actor: {
      environment: "development", issuer, subject: "synthetic-subject",
      internalUserId: principal.userId, role: "Owner",
    } };
    const service = new SensorIncidentService({ repository: () => repo, authorizeAction: async () => true });
    await assert.rejects(() => service.details(async () => forged, c, s.latestIncidentId),
      error => error.code === "UNAUTHENTICATED");
  });
  test("sensor incident error mapping is explicit and excludes arbitrary exception messages", () => {
    for (const [error, status] of [
      [new AlarmPersistenceError("NOT_FOUND"), 404], [new AlarmPersistenceError("VERSION_CONFLICT"), 409],
      [new AlarmPersistenceError("SCOPE_MISMATCH"), 403], [new AlarmPersistenceError("INVALID_STORAGE_DATA"), 503],
      [new AlarmIncidentActionError("ACTION_DENIED"), 403],
      [new AlarmIncidentActionError("ACTION_AUTH_UNAVAILABLE"), 503],
      [new AlarmPostgresUnavailable("COMMIT_OUTCOME_UNKNOWN"), 503],
      [new Error("Synthetic secret diagnostic"), 503],
    ]) {
      const mapped = sensorIncidentError(error);
      assert.equal(mapped.status, status);
      assert.equal(JSON.stringify(mapped.body).includes("secret diagnostic"), false);
    }
  });
}
