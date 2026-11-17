import assert from "node:assert/strict";
import { test } from "node:test";
import { isUserAllowed, userAuthorization, LEGACY_POOL_SCOPE } from "../src/middleware/user-authorization.ts";

const owner = { userId: "fixture-owner", name: "Fixture", role: "Owner", poolScope: LEGACY_POOL_SCOPE };
const member = { ...owner, role: "Member" };

test("every existing pool route has explicit read policy and unknown routes deny", () => {
  for (const path of ["/auth/me", "/users", "/pool/status", "/pool/connections",
    "/pool/devices", "/pool/devices/fixture", "/pool/sensor-readings", "/pool/esp32-telemetry",
    "/pool/sensor-readings/fixture", "/pool/safety-net-activity", "/alerts",
    "/alerts/fixture", "/family-members", "/family-members/fixture",
    "/emergency-contacts", "/emergency-contacts/fixture"]) {
    assert.equal(isUserAllowed(owner, "GET", path), true, path);
  }
  assert.equal(isUserAllowed(owner, "GET", "/new-unreviewed-api"), false);
  assert.equal(isUserAllowed({ ...owner, poolScope: "other-pool" }, "GET", "/alerts"), false);
  assert.equal(isUserAllowed({ ...owner, role: "Unknown" }, "GET", "/alerts"), false);
  assert.equal(isUserAllowed({ ...owner, role: "Admin" }, "POST", "/family-members"), true);
});

test("owners can manage records but cannot use user credentials for device ingestion", () => {
  for (const [method, path] of [
    ["POST", "/family-members"], ["PATCH", "/family-members/fixture"],
    ["DELETE", "/family-members/fixture"], ["POST", "/emergency-contacts"],
    ["PATCH", "/emergency-contacts/fixture"], ["DELETE", "/emergency-contacts/fixture"],
    ["POST", "/alerts/test"], ["PATCH", "/pool/devices/fixture"],
    ["PATCH", "/pool/sensor-readings/fixture"], ["POST", "/pool/devices/fixture/safety-net-actions"],
  ]) {
    assert.equal(isUserAllowed(owner, method, path), true);
    assert.equal(isUserAllowed(member, method, path), false);
  }
  assert.equal(isUserAllowed(owner, "POST", "/pool/sensor-readings"), false);
});

test("personal data is self-only and profile updates cannot escalate roles or change identity", () => {
  for (const principal of [owner, member]) {
    assert.equal(isUserAllowed(principal, "GET", "/users/someone-else"), false);
    assert.equal(isUserAllowed(principal, "PATCH", "/users/someone-else/notification-preferences", {}), false);
    assert.equal(isUserAllowed(principal, "PATCH", "/users/fixture-owner", { role: "Owner" }), false);
    assert.equal(isUserAllowed(principal, "PATCH", "/users/fixture-owner", { email: "new@example.com" }), false);
    assert.equal(isUserAllowed(principal, "PATCH", "/users/fixture-owner", { name: "Updated" }), true);
    assert.equal(isUserAllowed(principal, "PATCH", "/users/fixture-owner/notification-preferences", {}), true);
  }
  assert.equal(isUserAllowed(member, "GET", "/users"), false);
  assert.equal(isUserAllowed(member, "PATCH", "/alerts/fixture", {}), true);
});

async function request({ subject = null, principal = null, method = "GET", path = "/alerts", outage = false } = {}) {
  const result = { status: 200, called: 0 };
  const middleware = userAuthorization({
    subject: () => subject,
    findPrincipal: async () => { if (outage) throw new Error("private connection error"); return principal; },
  });
  await middleware({ method, path, body: {} }, {
    locals: {},
    status(code) { result.status = code; return this; },
    json(body) { result.body = body; },
  }, () => { result.called++; });
  return result;
}

test("missing session 401, valid unapproved subject 403, approved subject allowed once", async () => {
  assert.equal((await request()).status, 401);
  assert.equal((await request({ subject: "new-signup" })).status, 403);
  const allowed = await request({ subject: "approved", principal: owner });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.called, 1);
  const unavailable = await request({ subject: "approved", outage: true });
  assert.equal(unavailable.status, 503);
  assert.equal(JSON.stringify(unavailable).includes("private connection"), false);
});

test("ESP32 telemetry GET allows only approved roles for the existing pool", async () => {
  for (const role of ["Owner", "Admin", "Member"]) {
    const result = await request({
      subject: "approved",
      principal: { ...owner, role },
      path: "/pool/esp32-telemetry",
    });
    assert.equal(result.status, 200, role);
    assert.equal(result.called, 1, role);
  }
});

test("ESP32 telemetry GET denies authenticated accounts without valid pool access", async () => {
  for (const principal of [
    null,
    { ...owner, poolScope: "another-pool" },
    { ...owner, role: "Unknown" },
  ]) {
    const result = await request({
      subject: "signed-in",
      principal,
      path: "/pool/esp32-telemetry",
    });
    assert.equal(result.status, 403);
    assert.equal(result.body.code, "ACCESS_DENIED");
    assert.equal(result.called, 0);
  }
});

test("ESP32 telemetry GET requires a session and fails closed on access lookup errors", async () => {
  const signedOut = await request({ path: "/pool/esp32-telemetry", principal: owner });
  assert.equal(signedOut.status, 401);
  assert.equal(signedOut.body.code, "UNAUTHENTICATED");
  assert.equal(signedOut.called, 0);
  const unavailable = await request({
    subject: "signed-in", path: "/pool/esp32-telemetry", outage: true,
  });
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.body.code, "AUTH_UNAVAILABLE");
  assert.equal(unavailable.called, 0);
});

test("ESP32 read permission does not authorize writes or unreviewed subroutes", () => {
  for (const method of ["POST", "PATCH", "DELETE"]) {
    assert.equal(isUserAllowed(owner, method, "/pool/esp32-telemetry"), false, method);
  }
  assert.equal(isUserAllowed(owner, "GET", "/pool/esp32-telemetry/fixture"), false);
});

test("only health and exact device POST bypass user sessions", async () => {
  assert.equal((await request({ path: "/healthz" })).called, 1);
  assert.equal((await request({ method: "POST", path: "/pool/sensor-readings" })).called, 1);
  for (const [method, path] of [["PATCH", "/pool/sensor-readings/fixture"],
    ["GET", "/pool/sensor-readings"], ["POST", "/pool/sensor-readings/"], ["POST", "/healthz"]]) {
    assert.equal((await request({ method, path })).status, 401);
  }
});
