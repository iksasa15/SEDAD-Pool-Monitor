import { test } from "node:test";
import assert from "node:assert/strict";
import { SimulationError } from "../src/services/motors/simulation/model.ts";
import { SimulatedMotorCommandService } from "../src/services/motors/simulated-backend/command-service.ts";
import { InMemoryMotorRepository, RepositoryFailure } from "../src/services/motors/simulated-backend/memory-repository.ts";
import { canonical } from "../src/services/motors/simulated-backend/types.ts";

globalThis.fetch = () => { throw Error("Network forbidden in motor backend simulation"); };
const scope = { environment: "synthetic", poolScope: "pool-test" };
const target = { ...scope, safetyNetDeviceId: "net-a" };
const associations = [{ ...target, piDeviceId: "pi-a" },
  { ...scope, safetyNetDeviceId: "net-b", piDeviceId: "pi-b" }];
const limits = { sessionMs: 100, heartbeatMs: 20, grantMs: 10, maxRecords: 500 };
function fixture(overrides = {}) {
  let time = 0;
  const repository = overrides.repository ?? new InMemoryMotorRepository();
  const grants = new WeakMap();
  const contexts = {};
  for (const [name, kind, id, devices, actions] of [
    ["owner", "USER", "owner-a", ["net-a"], ["RAISE", "LOWER", "STOP"]],
    ["reader", "USER", "reader-a", ["net-a"], []],
    ["other", "USER", "owner-b", ["net-b"], ["RAISE", "LOWER", "STOP"]],
    ["device", "DEVICE", "pi-a", ["net-a"], []],
    ["deviceB", "DEVICE", "pi-b", ["net-b"], []],
  ]) {
    const context = Object.freeze({ fixture: name });
    contexts[name] = context;
    grants.set(context, { active: true, actor: Object.freeze({ ...scope, kind, id }), devices, actions });
  }
  const hooks = { beforeVerify: null };
  const authorization = {
    async verify(context, requested, permission) {
      if (hooks.beforeVerify) await hooks.beforeVerify(context, permission);
      const grant = context && typeof context === "object" ? grants.get(context) : null;
      if (!grant?.active || requested.environment !== grant.actor.environment ||
          requested.poolScope !== grant.actor.poolScope || !grant.devices.includes(requested.safetyNetDeviceId))
        return null;
      if (["CONTROL", "DEVICE_EVENT", "SESSION"].includes(permission.operation))
        return grant.actor.kind === "DEVICE" ? grant.actor : null;
      if (grant.actor.kind !== "USER") return null;
      if (permission.operation === "CREATE" && !grant.actions.includes(permission.action)) return null;
      return grant.actor;
    },
  };
  const configuration = {
    scope, associations, limits, commandTtlMs: 8, clock: () => time,
    repository, authorization, ...overrides,
  };
  const service = new SimulatedMotorCommandService(configuration);
  return {
    service, repository, contexts, grants, authorization, configuration, hooks,
    at(value) { time = value; },
    revoke(context) { grants.get(context).active = false; },
    open(sessionId = "session-a", deviceId = "net-a", context = contexts.device, bootId = "boot-a") {
      return service.openSession(context, deviceId, { sessionId, bootId });
    },
  };
}
function intent(session, action = "RAISE", idempotencyKey = "key-a") {
  return { action, idempotencyKey,
    expectedSessionId: action === "STOP" ? null : session.id,
    expectedBootId: action === "STOP" ? null : session.bootId,
    expectedGeneration: action === "STOP" ? null : session.generation };
}
function event(receipt, kind, sequence = "1", eventId = "event-a") {
  const command = receipt.command;
  return { type: "control", v: 1, kind: "event", event: kind, eventId, sequence,
    bootId: command.bootId, generation: command.generation, sessionId: command.sessionId,
    commandId: command.state.id, deliveryId: command.state.deliveryId };
}
async function denied(operation, code) {
  await assert.rejects(async () => operation(), error =>
    error instanceof SimulationError && error.code === code, code);
}
async function created(f = fixture(), action = "RAISE") {
  const session = await f.open();
  const response = await f.service.create(f.contexts.owner, "net-a", intent(session, action));
  return { ...f, session, response };
}
async function executing(f = fixture()) {
  const prepared = await created(f);
  await f.service.reportEvent(f.contexts.device, "net-a", event(prepared.response.receipt, "ACCEPTED"));
  await f.service.reportEvent(f.contexts.device, "net-a",
    event(prepared.response.receipt, "EXECUTING", "2", "event-b"));
  return prepared;
}

test("authorization defaults to denied without an injected verifier", async () => {
  const f = fixture({ authorization: undefined });
  await denied(() => f.open(), "ACCESS_DENIED");
  await denied(() => f.service.list({}, "net-a"), "ACCESS_DENIED");
  assert.equal(f.repository.inspect(target).sessions.size, 0);
});
test("opaque unknown contexts and saved actor snapshots are not verified identities", async () => {
  const f = await created();
  for (const context of [null, {}, { fixture: "owner" }, f.response.receipt.command.actor])
    await denied(() => f.service.get(context, "net-a", f.response.receipt.command.state.id), "ACCESS_DENIED");
});
test("authorized RAISE creates a pending command, immutable receipt, event and session association", async () => {
  const f = await created(), receipt = f.response.receipt;
  assert.equal(receipt.command.state.status, "PENDING");
  assert.equal(receipt.command.actor.id, "owner-a");
  assert.equal(receipt.command.piDeviceId, "pi-a");
  assert.equal(f.repository.inspect(target).idempotency.size, 1);
  const history = await f.service.history(f.contexts.owner, "net-a", receipt.command.state.id);
  assert.equal(history.events.length, 1);
  assert.equal(history.events[0].kind, "CREATED");
  const listed = await f.service.list(f.contexts.owner, "net-a");
  assert.equal(listed.commands.length, 1);
  assert.equal(listed.control.simulatedUartOutputs, "DISABLED");
});
test("authorized LOWER uses the same Stage 1 lifecycle without endpoint inference", async () => {
  const f = await created(fixture(), "LOWER");
  assert.equal(f.response.receipt.command.state.action, "LOWER");
  assert.equal(f.response.receipt.command.state.outcome, "UNKNOWN");
});
test("read permission is separate from permission to create motor commands", async () => {
  const f = await created();
  assert.equal((await f.service.list(f.contexts.reader, "net-a")).commands.length, 1);
  await denied(() => f.service.create(f.contexts.reader, "net-a", intent(f.session, "STOP", "stop")),
    "ACCESS_DENIED");
});
test("cross-device reads, histories, creations and device reports are denied", async () => {
  const f = await created(), id = f.response.receipt.command.state.id;
  await denied(() => f.service.get(f.contexts.other, "net-a", id), "ACCESS_DENIED");
  await denied(() => f.service.history(f.contexts.other, "net-a", id), "ACCESS_DENIED");
  await denied(() => f.service.create(f.contexts.owner, "net-b", intent(f.session)), "ACCESS_DENIED");
  await denied(() => f.service.reportEvent(f.contexts.deviceB, "net-a",
    event(f.response.receipt, "ACCEPTED")), "ACCESS_DENIED");
});
test("verified-looking cross-scope identities are rejected even if a verifier returns them", async () => {
  for (const patch of [{ poolScope: "other-pool" }, { environment: "other-env" }]) {
    const f = fixture({ authorization: { verify: async () =>
      ({ ...scope, kind: "USER", id: "owner-a", ...patch }) } });
    await denied(() => f.service.list({}, "net-a"), "ACCESS_DENIED");
  }
});
test("device identity must equal the explicitly associated Pi, independent of verifier permission", async () => {
  const f = fixture({ authorization: { verify: async () => ({ ...scope, kind: "DEVICE", id: "pi-b" }) } });
  await denied(() => f.open(), "DEVICE_ACCESS_DENIED");
});
test("user identity cannot open sessions, signal ownership or report device events", async () => {
  const f = await created();
  await denied(() => f.service.openSession(f.contexts.owner, "net-a",
    { sessionId: "session-b", bootId: "boot-a" }), "ACCESS_DENIED");
  await denied(() => f.service.signal(f.contexts.owner, "net-a", { kind: "bleConnect" }), "ACCESS_DENIED");
  await denied(() => f.service.reportEvent(f.contexts.owner, "net-a",
    event(f.response.receipt, "ACCEPTED")), "ACCESS_DENIED");
});
test("actor, role, permissions, pool and expiry fields cannot be injected in command bodies", async () => {
  const f = fixture(), session = await f.open();
  for (const patch of [{ actorId: "admin" }, { role: "Owner" }, { permissions: ["all"] },
    { poolScope: "other" }, { deviceId: "net-b" }, { expiresAtTick: 9999 }])
    await denied(() => f.service.create(f.contexts.owner, "net-a",
      { ...intent(session), ...patch }), "INVALID_INPUT");
  assert.equal(f.repository.inspect(target).commands.size, 0);
});
test("missing association denies without selecting a device by name/type", async () => {
  const f = fixture({ associations: [] });
  await denied(() => f.open(), "ASSOCIATION_MISSING");
  assert.equal(f.repository.inspect(target).controller, null);
});
test("duplicate net association and one Pi assigned to two nets are ambiguous", async () => {
  for (const rows of [[associations[0], associations[0]],
    [associations[0], { ...associations[1], piDeviceId: "pi-a" }]]) {
    const f = fixture({ associations: rows });
    await denied(() => f.open(), "ASSOCIATION_AMBIGUOUS");
  }
});
test("association snapshot is independent of later caller mutation", async () => {
  const rows = structuredClone(associations), f = fixture({ associations: rows });
  rows[0].piDeviceId = "pi-b";
  assert.equal((await f.open()).piDeviceId, "pi-a");
});
test("identical idempotent retry returns the exact original receipt without writing", async () => {
  const f = await created(), before = f.repository.inspect(target);
  const replay = await f.service.create(f.contexts.owner, "net-a", intent(f.session));
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.receipt, f.response.receipt);
  assert.deepEqual(f.repository.inspect(target), before);
});
test("canonical fingerprints ignore object-key insertion order, not request fields", async () => {
  const f = await created();
  const reversed = Object.fromEntries(Object.entries(intent(f.session)).reverse());
  assert.equal((await f.service.create(f.contexts.owner, "net-a", reversed)).replayed, true);
  await denied(() => f.service.create(f.contexts.owner, "net-a",
    intent(f.session, "LOWER")), "IDEMPOTENCY_CONFLICT");
});
test("idempotency binds boot, generation, session and action before stale-context rejection", async () => {
  const f = await created();
  for (const patch of [{ expectedSessionId: "different" }, { expectedBootId: "boot-b" },
    { expectedGeneration: "1" }, { action: "LOWER" }])
    await denied(() => f.service.create(f.contexts.owner, "net-a",
      { ...intent(f.session), ...patch }), "IDEMPOTENCY_CONFLICT");
});
test("replays recheck current action permission and revoked identity", async () => {
  const f = await created();
  f.grants.get(f.contexts.owner).actions = [];
  await denied(() => f.service.create(f.contexts.owner, "net-a", intent(f.session)), "ACCESS_DENIED");
  f.grants.get(f.contexts.owner).actions = ["RAISE"];
  f.revoke(f.contexts.owner);
  await denied(() => f.service.create(f.contexts.owner, "net-a", intent(f.session)), "ACCESS_DENIED");
  await denied(() => f.service.list(f.contexts.owner, "net-a"), "ACCESS_DENIED");
});
test("actor-scoped idempotency does not let a different authorized actor replay a receipt", async () => {
  const f = await created();
  const other = Object.freeze({});
  f.grants.set(other, { active: true, actor: { ...scope, kind: "USER", id: "another-owner" },
    devices: ["net-a"], actions: ["RAISE"] });
  await denied(() => f.service.create(other, "net-a", intent(f.session)), "MOVEMENT_BUSY");
  assert.equal(f.repository.inspect(target).idempotency.size, 1);
});
test("concurrent identical requests create exactly one command and one receipt", async () => {
  const f = fixture(), session = await f.open();
  const responses = await Promise.all(Array.from({ length: 12 }, () =>
    f.service.create(f.contexts.owner, "net-a", intent(session))));
  assert.equal(responses.filter(row => !row.replayed).length, 1);
  assert.ok(responses.every(row => canonical(row.receipt) === canonical(responses[0].receipt)));
  const state = f.repository.inspect(target);
  assert.equal(state.commands.size, 1); assert.equal(state.events.length, 1);
  assert.equal(state.idempotency.size, 1);
});
test("concurrent RAISE and LOWER permit exactly one outstanding movement", async () => {
  const f = fixture(), session = await f.open();
  const results = await Promise.allSettled(["RAISE", "LOWER"].map((action, i) =>
    f.service.create(f.contexts.owner, "net-a", intent(session, action, `key-${i}`))));
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(results.find(r => r.status === "rejected").reason.code, "MOVEMENT_BUSY");
  const state = f.repository.inspect(target);
  assert.equal(state.commands.size, 1);
  assert.equal([...state.commands.values()][0].state.status, "PENDING");
});
test("same-turn STOP outranks queued movement creation and leaves no outstanding movement", async () => {
  const f = fixture(), session = await f.open();
  const results = await Promise.allSettled([
    f.service.create(f.contexts.owner, "net-a", intent(session)),
    f.service.create(f.contexts.owner, "net-a", intent(session, "STOP", "stop-a")),
  ]);
  assert.equal(results[1].status, "fulfilled");
  assert.equal(results[1].value.receipt.command.state.status, "CONFIRMED");
  assert.equal(results[0].status, "rejected");
  const list = await f.service.list(f.contexts.owner, "net-a");
  assert.equal(list.control.owner, "NONE");
  assert.ok(list.commands.every(row => ["CONFIRMED", "FAILED", "EXPIRED"].includes(row.state.status)));
});
test("STOP arriving during an in-flight creation preempts the committed pending command", async () => {
  const f = fixture(), session = await f.open();
  let release, entered;
  const block = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  f.hooks.beforeVerify = async (context, permission) => {
    if (permission.operation === "CREATE" && permission.action === "RAISE") { entered(); await block; }
  };
  const creating = f.service.create(f.contexts.owner, "net-a", intent(session));
  await started;
  const stopping = f.service.create(f.contexts.owner, "net-a", intent(session, "STOP", "stop-a"));
  release();
  const [movement, stopped] = await Promise.all([creating, stopping]);
  assert.equal(movement.receipt.command.state.status, "PENDING");
  assert.equal(stopped.receipt.command.state.status, "CONFIRMED");
  const current = await f.service.get(f.contexts.owner, "net-a", movement.receipt.command.state.id);
  assert.equal(current.command.state.reason, "STOP_PREEMPTED");
});
test("STOP preempts execution through Stage 1 without claiming physical stationary", async () => {
  const f = await executing();
  const stopped = await f.service.create(f.contexts.owner, "net-a", intent(f.session, "STOP", "stop"));
  assert.equal(stopped.receipt.command.state.outcome, "OUTPUTS_DISABLED");
  const current = await f.service.get(f.contexts.owner, "net-a", f.response.receipt.command.state.id);
  assert.equal(current.command.state.status, "FAILED");
  assert.equal(current.control.simulatedUartOutputs, "DISABLED");
  assert.equal(current.control.physicallyStationary, null);
});
test("BLE preempts UART; UART STOP remains denied and cannot override ownership", async () => {
  const f = await executing();
  await f.service.signal(f.contexts.device, "net-a", { kind: "bleConnect" });
  await denied(() => f.service.create(f.contexts.owner, "net-a", intent(f.session, "STOP", "stop")),
    "BLE_OWNS_CONTROL");
  const list = await f.service.list(f.contexts.owner, "net-a");
  assert.equal(list.control.owner, "BLE"); assert.equal(list.commands[0].state.status, "FAILED");
});
test("BLE release requires fresh acquisition and a new command; replay never recreates work", async () => {
  const f = await created();
  await f.service.signal(f.contexts.device, "net-a", { kind: "bleConnect" });
  await f.service.signal(f.contexts.device, "net-a", { kind: "bleDisconnect" });
  assert.equal((await f.service.create(f.contexts.owner, "net-a", intent(f.session))).replayed, true);
  await denied(() => f.service.create(f.contexts.owner, "net-a",
    intent(f.session, "LOWER", "new-key")), "CONTROL_NOT_READY");
  const session = await f.open("session-b");
  await denied(() => f.service.create(f.contexts.owner, "net-a",
    intent(f.session, "LOWER", "new-key")), "STALE_CONTROL_CONTEXT");
  assert.equal((await f.service.create(f.contexts.owner, "net-a",
    intent(session, "LOWER", "new-key"))).receipt.command.state.status, "PENDING");
});
test("concurrent duplicate device events apply exactly once", async () => {
  const f = await created(), frame = event(f.response.receipt, "ACCEPTED");
  const results = await Promise.all(Array.from({ length: 8 }, () =>
    f.service.reportEvent(f.contexts.device, "net-a", frame)));
  assert.equal(results.filter(row => !row.replayed).length, 1);
  const current = await f.service.get(f.contexts.owner, "net-a", frame.commandId);
  assert.equal(current.command.state.status, "ACCEPTED");
  assert.equal(current.command.version, 2);
  assert.equal(f.repository.inspect(target).deviceEvents.size, 1);
});
test("changed duplicate device events are rejected before mutating command state", async () => {
  const f = await created(), frame = event(f.response.receipt, "ACCEPTED");
  await f.service.reportEvent(f.contexts.device, "net-a", frame);
  const before = f.repository.inspect(target);
  await denied(() => f.service.reportEvent(f.contexts.device, "net-a",
    { ...frame, event: "EXECUTING" }), "DEVICE_EVENT_CONFLICT");
  assert.deepEqual(f.repository.inspect(target), before);
});
test("duplicate-event replay requires current device authorization", async () => {
  const f = await created(), frame = event(f.response.receipt, "ACCEPTED");
  await f.service.reportEvent(f.contexts.device, "net-a", frame);
  f.revoke(f.contexts.device);
  await denied(() => f.service.reportEvent(f.contexts.device, "net-a", frame), "ACCESS_DENIED");
});
test("new device events enforce boot, generation, session, delivery and sequence", async () => {
  for (const [patch, code] of [
    [{ bootId: "old-boot" }, "STALE_CONTROL_CONTEXT"],
    [{ generation: "1" }, "STALE_CONTROL_CONTEXT"],
    [{ sessionId: "old-session" }, "STALE_CONTROL_CONTEXT"],
    [{ deliveryId: "wrong-delivery" }, "COMMAND_NOT_FOUND"],
  ]) {
    const f = await created();
    await denied(() => f.service.reportEvent(f.contexts.device, "net-a",
      { ...event(f.response.receipt, "ACCEPTED"), ...patch }), code);
  }
  const f = await created();
  await f.service.reportEvent(f.contexts.device, "net-a", event(f.response.receipt, "ACCEPTED", "2"));
  await denied(() => f.service.reportEvent(f.contexts.device, "net-a",
    event(f.response.receipt, "EXECUTING", "1", "event-b")), "STALE_DEVICE_EVENT");
});
test("device cannot skip ACCEPTED and jump from PENDING to EXECUTING", async () => {
  const f = await created();
  await denied(() => f.service.reportEvent(f.contexts.device, "net-a",
    event(f.response.receipt, "EXECUTING")), "INVALID_TRANSITION");
  assert.equal((await f.service.get(f.contexts.owner, "net-a",
    f.response.receipt.command.state.id)).command.state.status, "PENDING");
});
test("movement completion with outputs-disabled evidence remains unverified", async () => {
  const f = await executing();
  await f.service.reportEvent(f.contexts.device, "net-a",
    event(f.response.receipt, "OUTPUTS_DISABLED", "3", "event-c"));
  const current = await f.service.get(f.contexts.owner, "net-a", f.response.receipt.command.state.id);
  assert.equal(current.command.state.status, "FAILED");
  assert.equal(current.command.state.reason, "POSITION_UNVERIFIED");
  assert.equal(current.control.physicalPosition, "UNKNOWN");
});
test("original creation and event receipts remain immutable after later lifecycle changes", async () => {
  const f = await created(), id = f.response.receipt.command.state.id;
  const accepted = await f.service.reportEvent(f.contexts.device, "net-a",
    event(f.response.receipt, "ACCEPTED"));
  await f.service.reportEvent(f.contexts.device, "net-a", event(f.response.receipt, "EXECUTING", "2", "event-b"));
  const before = f.repository.inspect(target);
  const retry = await f.service.create(f.contexts.owner, "net-a", intent(f.session));
  const replayedEvent = await f.service.reportEvent(f.contexts.device, "net-a", event(f.response.receipt, "ACCEPTED"));
  assert.deepEqual(f.repository.inspect(target), before);
  assert.deepEqual(retry.receipt, f.response.receipt);
  assert.equal(retry.receipt.command.state.status, "PENDING");
  assert.deepEqual(replayedEvent.receipt, accepted.receipt);
  assert.equal(replayedEvent.receipt.command.state.status, "ACCEPTED");
  assert.equal((await f.service.get(f.contexts.owner, "net-a", id)).command.state.status, "EXECUTING");
});
test("command expiration is persisted and never converted into execution on retry", async () => {
  const f = await created(); f.at(8);
  const current = await f.service.get(f.contexts.owner, "net-a", f.response.receipt.command.state.id);
  assert.equal(current.command.state.status, "EXPIRED");
  assert.equal((await f.service.create(f.contexts.owner, "net-a", intent(f.session))).receipt.command.state.status,
    "PENDING");
  await denied(() => f.service.reportEvent(f.contexts.device, "net-a",
    event(f.response.receipt, "ACCEPTED")), "NO_ACTIVE_COMMAND");
  assert.equal((await f.service.get(f.contexts.owner, "net-a",
    f.response.receipt.command.state.id)).control.simulatedUartOutputs, "DISABLED");
});
test("heartbeat/session expiry and explicit communication loss fail executing commands", async () => {
  for (const mode of ["expiry", "loss"]) {
    const f = await executing();
    if (mode === "expiry") f.at(20);
    else await f.service.signal(f.contexts.device, "net-a", { kind: "communicationLost" });
    const current = await f.service.get(f.contexts.owner, "net-a", f.response.receipt.command.state.id);
    assert.equal(current.command.state.status, "FAILED");
    assert.equal(current.control.owner, "NONE");
    assert.equal(current.control.simulatedUartOutputs, "DISABLED");
  }
});
test("heartbeats reuse Stage 1 challenges without extending movement grants", async () => {
  const f = fixture(), session = await f.open(); f.at(5);
  const grant = session.grant;
  const frame = { type: "control", v: 1, kind: "heartbeat", bootId: grant.bootId,
    generation: grant.generation, sessionId: grant.sessionId, sequence: "1", challengeId: grant.challengeId };
  const updated = await f.service.heartbeat(f.contexts.device, "net-a", frame);
  assert.equal(updated.grant.heartbeatUntilTick, 25);
  assert.equal(updated.grant.expiresAtTick, grant.expiresAtTick);
  await denied(() => f.service.heartbeat(f.contexts.device, "net-a",
    { ...frame, sequence: "2" }), "INVALID_CHALLENGE");
  assert.equal((await f.service.list(f.contexts.owner, "net-a")).control.owner, "NONE");
});
test("reboot cannot recover old boot identity or movement permissions", async () => {
  const f = await executing();
  await f.service.signal(f.contexts.device, "net-a", { kind: "reboot", bootId: "boot-b" });
  await denied(() => f.open("session-b"), "STALE_CONTROL_CONTEXT");
  const session = await f.open("session-b", "net-a", f.contexts.device, "boot-b");
  await denied(() => f.service.create(f.contexts.owner, "net-a",
    intent(f.session, "RAISE", "key-b")), "STALE_CONTROL_CONTEXT");
  assert.equal((await f.service.create(f.contexts.owner, "net-a",
    intent(session, "RAISE", "key-b"))).receipt.command.state.status, "PENDING");
});
test("creation failure rolls back commands, events, receipts, counters and controller journal", async () => {
  const f = fixture(), session = await f.open(), before = f.repository.inspect(target);
  f.repository.failNextCommit(target);
  await assert.rejects(() => f.service.create(f.contexts.owner, "net-a", intent(session)), RepositoryFailure);
  assert.deepEqual(f.repository.inspect(target), before);
  assert.equal(f.repository.isStorageFenced(target), true);
  await denied(() => f.service.create(f.contexts.owner, "net-a", intent(session)), "CONTROL_REACQUISITION_REQUIRED");
  const next = await f.open("session-b");
  assert.equal(f.repository.isStorageFenced(target), false);
  await f.service.create(f.contexts.owner, "net-a", intent(next));
});
test("STOP commit failure rolls back its receipt but fail-closes subsequent control views", async () => {
  const f = await executing(), before = f.repository.inspect(target);
  f.repository.failNextCommit(target);
  await assert.rejects(() => f.service.create(f.contexts.owner, "net-a",
    intent(f.session, "STOP", "stop-a")), RepositoryFailure);
  assert.deepEqual(f.repository.inspect(target), before);
  const current = await f.service.get(f.contexts.owner, "net-a", f.response.receipt.command.state.id);
  assert.equal(current.control.storageFenced, true);
  assert.equal(current.control.simulatedUartOutputs, "DISABLED");
  assert.equal(current.command.state.status, "FAILED");
  assert.equal(f.repository.inspect(target).idempotency.size, 1);
});
test("device-event failure rolls back lifecycle, history and event idempotency together", async () => {
  const f = await created(), before = f.repository.inspect(target);
  f.repository.failNextCommit(target);
  await assert.rejects(() => f.service.reportEvent(f.contexts.device, "net-a",
    event(f.response.receipt, "ACCEPTED")), RepositoryFailure);
  assert.deepEqual(f.repository.inspect(target), before);
  assert.equal(f.repository.inspect(target).deviceEvents.size, 0);
});
test("lost response after commit replays original receipt without another write", async () => {
  const f = fixture(), session = await f.open();
  f.repository.failNextCommit(target, "LOST_RESPONSE");
  await assert.rejects(() => f.service.create(f.contexts.owner, "net-a", intent(session)),
    error => error instanceof RepositoryFailure && error.code === "COMMIT_OUTCOME_UNKNOWN");
  const committed = f.repository.inspect(target);
  assert.equal(committed.commands.size, 1);
  const replay = await f.service.create(f.contexts.owner, "net-a", intent(session));
  assert.equal(replay.replayed, true);
  assert.equal(replay.receipt.command.state.status, "PENDING");
  assert.deepEqual(f.repository.inspect(target), committed);
  assert.equal(f.repository.isStorageFenced(target), true);
});
test("authorization lookup failures deny safely and do not leak provider errors", async () => {
  const f = fixture({ authorization: { verify: async () => { throw Error("private-provider-detail"); } } });
  await denied(() => f.service.list({}, "net-a"), "AUTH_UNAVAILABLE");
});
test("invalid IDs and missing commands return explicit errors without guessed results", async () => {
  const f = fixture();
  await denied(() => f.service.list(f.contexts.owner, "../net"), "INVALID_DEVICE");
  await denied(() => f.service.get(f.contexts.owner, "net-a", ""), "INVALID_COMMAND_ID");
  await denied(() => f.service.get(f.contexts.owner, "net-a", "missing"), "COMMAND_NOT_FOUND");
  await denied(() => f.service.history(f.contexts.owner, "net-a", "missing"), "COMMAND_NOT_FOUND");
});
test("repository scope locks coordinate multiple service instances and isolate other devices", async () => {
  const f = fixture(), session = await f.open();
  const second = new SimulatedMotorCommandService(f.configuration);
  const results = await Promise.allSettled([
    f.service.create(f.contexts.owner, "net-a", intent(session)),
    second.create(f.contexts.owner, "net-a", intent(session, "LOWER", "other-key")),
  ]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  const sessionB = await f.open("session-b", "net-b", f.contexts.deviceB);
  await f.service.create(f.contexts.other, "net-b", intent(sessionB));
  assert.equal(f.repository.inspect(target).commands.size, 1);
  assert.equal(f.repository.inspect({ ...target, safetyNetDeviceId: "net-b" }).commands.size, 1);
});
test("repository rollback releases its lock and escaped draft references cannot mutate storage", async () => {
  const repository = new InMemoryMotorRepository();
  let escaped;
  await repository.withDevice(target, "NORMAL", async tx => { escaped = tx.state; tx.state.counter = 1; });
  escaped.counter = 99;
  assert.equal(repository.inspect(target).counter, 1);
  await assert.rejects(() => repository.withDevice(target, "NORMAL", async tx => {
    tx.state.counter = 2; throw new SimulationError("EXPECTED_REJECTION");
  }));
  assert.equal(repository.inspect(target).counter, 1);
  await repository.withDevice(target, "NORMAL", async tx => { tx.state.counter = 3; });
  assert.equal(repository.inspect(target).counter, 3);
});
test("returned receipts, commands and histories cannot be mutated", async () => {
  const f = await created(), id = f.response.receipt.command.state.id;
  assert.throws(() => { f.response.receipt.command.state.status = "CONFIRMED"; }, TypeError);
  const history = await f.service.history(f.contexts.owner, "net-a", id);
  assert.throws(() => history.events.pop(), TypeError);
  const inspected = f.repository.inspect(target); inspected.commands.clear();
  assert.equal((await f.service.list(f.contexts.owner, "net-a")).commands.length, 1);
});
test("canonical fingerprints preserve uint64 string precision", () => {
  assert.notEqual(canonical({ generation: "9007199254740992" }), canonical({ generation: "9007199254740993" }));
});
test("idempotent historical replay does not require a healthy clock; new control fails closed", async () => {
  const f = await created(), before = f.repository.inspect(target);
  f.at(NaN);
  assert.equal((await f.service.create(f.contexts.owner, "net-a", intent(f.session))).replayed, true);
  assert.deepEqual(f.repository.inspect(target), before);
  await denied(() => f.service.list(f.contexts.owner, "net-a"), "CLOCK_UNAVAILABLE");
  assert.equal(f.repository.isStorageFenced(target), true);
  f.at(0);
  const current = await f.service.get(f.contexts.owner, "net-a", f.response.receipt.command.state.id);
  assert.equal(current.control.simulatedUartOutputs, "DISABLED");
  assert.equal(current.command.state.status, "FAILED");
});
test("authorization is rechecked after waiting for the transaction lock", async () => {
  const f = await created();
  let release, entered;
  const held = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const blocker = f.repository.withDevice(target, "NORMAL", async tx => {
    entered(); await held; tx.skipCommit();
  });
  await started;
  const retry = f.service.create(f.contexts.owner, "net-a", intent(f.session));
  f.revoke(f.contexts.owner); release();
  await blocker;
  await denied(() => retry, "ACCESS_DENIED");
  assert.equal(f.repository.inspect(target).commands.size, 1);
});
test("duplicate event replay after BLE takeover returns history, never current control state", async () => {
  const f = await created(), frame = event(f.response.receipt, "ACCEPTED");
  const original = await f.service.reportEvent(f.contexts.device, "net-a", frame);
  await f.service.signal(f.contexts.device, "net-a", { kind: "bleConnect" });
  const before = f.repository.inspect(target);
  const retry = await f.service.reportEvent(f.contexts.device, "net-a", frame);
  assert.deepEqual(retry.receipt, original.receipt);
  assert.equal(retry.receipt.command.state.status, "ACCEPTED");
  assert.deepEqual(f.repository.inspect(target), before);
  const current = await f.service.get(f.contexts.owner, "net-a", frame.commandId);
  assert.equal(current.command.state.status, "FAILED");
  assert.equal(current.control.owner, "BLE");
});
test("device rejection invalidates the session without inventing a successful position", async () => {
  const f = await created();
  await f.service.reportEvent(f.contexts.device, "net-a", event(f.response.receipt, "REJECTED"));
  const current = await f.service.get(f.contexts.owner, "net-a", f.response.receipt.command.state.id);
  assert.equal(current.command.state.status, "FAILED");
  assert.equal(current.command.state.outcome, "UNKNOWN");
  assert.equal(current.control.owner, "NONE");
});
test("controller journal inconsistency latches storage rather than claiming readiness", async () => {
  const f = await created();
  await f.repository.withDevice(target, "NORMAL", async tx => {
    tx.state.controller.steps[0].error = "contradictory-fixture";
  });
  await denied(() => f.service.list(f.contexts.owner, "net-a"), "JOURNAL_REPLAY_INVALID");
  assert.equal(f.repository.isStorageFenced(target), true);
});
test("composition configuration cannot swap the clock/repository after service creation", async () => {
  const f = fixture(), original = f.repository;
  f.configuration.repository = new InMemoryMotorRepository();
  f.configuration.clock = () => { throw Error("must not use replacement"); };
  const session = await f.open();
  await f.service.create(f.contexts.owner, "net-a", intent(session));
  assert.equal(original.inspect(target).commands.size, 1);
  assert.equal(f.configuration.repository.inspect(target).commands.size, 0);
});
