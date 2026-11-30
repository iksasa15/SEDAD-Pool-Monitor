import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ACTIONS, STATUSES, SimulationError, createCommand, transition, fail,
} from "../src/services/motors/simulation/model.ts";
import {
  MAX_FRAME_BYTES, validateFrame, decodeFrame, encodeFrame, FrameDecoder,
} from "../src/services/motors/simulation/protocol.ts";
import { MotorSimulation } from "../src/services/motors/simulation/arbiter.ts";

// No HTTP transport, real clock, hardware, DB, services, credentials or timers.
globalThis.fetch = () => { throw new Error("Network is forbidden in motor simulation tests"); };
const header = kind => ({ type: "control", v: 1, kind });
const limits = { sessionMs: 100, heartbeatMs: 20, grantMs: 10, maxRecords: 100 };
function fixture(options = limits) {
  let time = 0;
  const sim = new MotorSimulation(() => time, "boot-a", options);
  return { sim, at(value) { time = value; } };
}
function acquire(sim, sessionId = "session-a") {
  const hello = sim.hello();
  return sim.receive({ ...header("acquire"), bootId: hello.bootId,
    generation: hello.generation, sessionId });
}
function movement(grant, patch = {}) {
  return {
    ...header("command"), bootId: grant.bootId, generation: grant.generation,
    sessionId: grant.sessionId, commandId: "command-a", deliveryId: "delivery-a",
    sequence: "1", action: "RAISE", expiresAtTick: grant.expiresAtTick,
    grantId: grant.grantId, ...patch,
  };
}
function heartbeat(grant, sequence) {
  return { ...header("heartbeat"), bootId: grant.bootId, generation: grant.generation,
    sessionId: grant.sessionId, challengeId: grant.challengeId, sequence };
}
function stop(grant, patch = {}) {
  return movement(grant, { action: "STOP", grantId: null, commandId: "stop-a",
    deliveryId: "stop-delivery-a", sequence: "2", ...patch });
}
function running(f = fixture(), action = "RAISE") {
  const grant = acquire(f.sim), frame = movement(grant, { action });
  f.sim.receive(frame); f.sim.admit(frame.commandId); f.sim.start(frame.commandId);
  return { ...f, grant, frame };
}
function rejected(operation, code) {
  assert.throws(operation, error => error instanceof SimulationError &&
    (!code || error.code === code), code);
}
function commandState(action, status) {
  let c = createCommand("c", "d", action, 0, 100);
  if (status === "PENDING") return c;
  if (status === "FAILED") return fail(c, 1, "SYNTHETIC_FAILURE");
  if (status === "EXPIRED") return transition(c, "EXPIRED", 100);
  c = transition(c, "ACCEPTED", 1);
  if (status === "ACCEPTED") return c;
  if (action !== "STOP") c = transition(c, "EXECUTING", 2);
  if (status === "EXECUTING") return c;
  return transition(c, "CONFIRMED", 3, action === "STOP" ? { kind: "OUTPUTS_DISABLED" } :
    { kind: "PHYSICAL_ENDPOINT", endpoint: action === "RAISE" ? "RAISED" : "LOWERED", verified: true });
}
const allowed = {
  PENDING: ["ACCEPTED", "FAILED", "EXPIRED"],
  ACCEPTED: ["EXECUTING", "FAILED"],
  EXECUTING: ["CONFIRMED", "FAILED"], CONFIRMED: [], FAILED: [], EXPIRED: [],
};
// Full reachable from/to matrix, including every self-transition and terminal
// reopening. STOP cannot reach EXECUTING, tested explicitly below.
for (const action of ACTIONS) {
  const sources = action === "STOP" ? STATUSES.filter(s => s !== "EXECUTING") : STATUSES;
  for (const from of sources) for (const to of STATUSES) {
    const valid = from === "ACCEPTED" && action === "STOP"
      ? ["CONFIRMED", "FAILED"].includes(to) : allowed[from].includes(to);
    test(`lifecycle ${action}: ${from} -> ${to} ${valid ? "allowed" : "rejected"}`, () => {
      const command = commandState(action, from), now = to === "EXPIRED" || from === "EXPIRED" ? 100 : 5;
      const evidence = action === "STOP" ? { kind: "OUTPUTS_DISABLED" } :
        { kind: "PHYSICAL_ENDPOINT", endpoint: action === "RAISE" ? "RAISED" : "LOWERED", verified: true };
      if (valid) assert.equal(transition(command, to, now, evidence).status, to);
      else rejected(() => transition(command, to, now, evidence), "INVALID_TRANSITION");
    });
  }
}
test("lifecycle rejects unknown statuses/actions, invalid IDs and backwards event times", () => {
  rejected(() => createCommand("c", "d", "UP", 0, 10));
  rejected(() => createCommand("", "d", "STOP", 0, 10));
  const c = transition(createCommand("c", "d", "RAISE", 0, 10), "ACCEPTED", 2);
  rejected(() => transition(c, "EXECUTING", 1), "INVALID_EVENT_ORDER");
  rejected(() => transition(c, "RUNNING", 3), "INVALID_TRANSITION");
  for (const value of [NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])
    rejected(() => createCommand("c", "d", "RAISE", value, 10));
});
test("expiration boundaries reject admission/start exactly at deadline and early expiry", () => {
  const c = createCommand("c", "d", "RAISE", 0, 10);
  rejected(() => transition(c, "ACCEPTED", 10), "COMMAND_EXPIRED");
  rejected(() => transition(transition(c, "ACCEPTED", 1), "EXECUTING", 10), "COMMAND_EXPIRED");
  rejected(() => transition(c, "EXPIRED", 9), "NOT_EXPIRED");
  assert.equal(transition(c, "EXPIRED", 10).status, "EXPIRED");
});
test("contradictory existing records and invalid runtime action/state shapes are rejected", () => {
  const c = commandState("RAISE", "ACCEPTED");
  for (const patch of [{ action: "UP" }, { outcome: "VERIFIED_RAISED" },
    { simulationOnly: false }, { updatedAtTick: 101 }, { extra: true },
    { expiresAtTick: 0 }, { createdAtTick: 2 }, { id: null }])
    rejected(() => transition({ ...c, ...patch }, "FAILED", 5));
  rejected(() => transition({ ...commandState("STOP", "ACCEPTED"), status: "EXECUTING" },
    "CONFIRMED", 5, { kind: "OUTPUTS_DISABLED" }), "INVALID_COMMAND");
});
test("acceptance, outputs-driven, estimated/unknown/timer-only evidence never proves position", () => {
  const c = commandState("RAISE", "EXECUTING");
  for (const evidence of [{ kind: "UNKNOWN" }, { kind: "ESTIMATED_POSITION", fraction: 1 },
    { kind: "OUTPUTS_DISABLED" }, { kind: "TIMER_COMPLETED" },
    { kind: "PHYSICAL_ENDPOINT", endpoint: "LOWERED", verified: true },
    { kind: "PHYSICAL_ENDPOINT", endpoint: "RAISED", verified: false }])
    rejected(() => transition(c, "CONFIRMED", 5, evidence));
  assert.equal(commandState("RAISE", "ACCEPTED").outcome, "UNKNOWN");
  assert.equal(c.outcome, "UNKNOWN");
});
test("STOP confirmation proves only disabled outputs, never stationary mechanism", () => {
  const c = commandState("STOP", "ACCEPTED");
  rejected(() => transition(c, "EXECUTING", 2), "INVALID_TRANSITION");
  rejected(() => transition(c, "CONFIRMED", 2, { kind: "UNKNOWN" }), "INSUFFICIENT_EVIDENCE");
  assert.equal(transition(c, "CONFIRMED", 2, { kind: "OUTPUTS_DISABLED" }).outcome, "OUTPUTS_DISABLED");
});
for (const action of ["RAISE", "LOWER"]) {
  test(`valid ${action} queue/admission/execution are separate nonphysical steps`, () => {
    const { sim } = fixture(), grant = acquire(sim), frame = movement(grant, { action });
    assert.equal(sim.receive(frame).status, "PENDING");
    assert.equal(sim.snapshot().simulatedUartOutputs, "DISABLED");
    assert.equal(sim.admit(frame.commandId).status, "ACCEPTED");
    assert.equal(sim.snapshot().simulatedUartOutputs, "DISABLED");
    assert.equal(sim.start(frame.commandId).status, "EXECUTING");
    assert.equal(sim.snapshot().simulatedUartOutputs, action);
    assert.equal(sim.snapshot().physicalPosition, "UNKNOWN");
  });
  test(`simulated verified endpoint can confirm ${action}; physical state is not inferred`, () => {
    const { sim, frame } = running(fixture(), action);
    const result = sim.complete(frame.commandId, { kind: "PHYSICAL_ENDPOINT",
      endpoint: action === "RAISE" ? "RAISED" : "LOWERED", verified: true });
    assert.equal(result.status, "CONFIRMED");
    assert.equal(sim.snapshot().owner, "NONE");
    assert.equal(sim.snapshot().physicalPosition, "UNKNOWN");
  });
}
test("valid UART STOP with no queued movement confirms disabled outputs", () => {
  const { sim } = fixture(), grant = acquire(sim);
  assert.equal(sim.receive(stop(grant, { sequence: "1" })).outcome, "OUTPUTS_DISABLED");
  assert.equal(sim.snapshot().physicallyStationary, null);
  assert.equal(sim.snapshot().owner, "NONE");
});
for (const phase of ["PENDING", "ACCEPTED", "EXECUTING"]) {
  test(`STOP preempts ${phase} movement and invalidates session/grant without resumption`, () => {
    const { sim } = fixture(), grant = acquire(sim), frame = movement(grant);
    sim.receive(frame);
    if (phase !== "PENDING") sim.admit(frame.commandId);
    if (phase === "EXECUTING") sim.start(frame.commandId);
    assert.equal(sim.receive(stop(grant)).status, "CONFIRMED");
    const state = sim.snapshot(), old = state.commands.find(c => c.id === frame.commandId);
    assert.equal(old.status, "FAILED"); assert.equal(old.reason, "STOP_PREEMPTED");
    assert.equal(state.simulatedUartOutputs, "DISABLED"); assert.equal(state.owner, "NONE");
    rejected(() => sim.receive(frame), "STALE_FENCE");
  });
}
test("BLE connection immediately stops UART movement and fences pending work", () => {
  const { sim, frame } = running();
  sim.bleConnect();
  const state = sim.snapshot();
  assert.equal(state.owner, "BLE"); assert.equal(state.sessionId, null);
  assert.equal(state.simulatedUartOutputs, "DISABLED");
  assert.equal(state.commands[0].reason, "BLE_PREEMPTED");
  rejected(() => sim.start(frame.commandId), "NO_ACTIVE_COMMAND");
});
test("delayed movement and UART STOP are rejected while BLE owns control", () => {
  const { sim, grant, frame } = running();
  sim.bleConnect();
  rejected(() => sim.receive(frame), "BLE_OWNS_CONTROL");
  rejected(() => sim.receive(stop(grant)), "BLE_OWNS_CONTROL");
  assert.equal(sim.snapshot().owner, "BLE");
});
test("BLE disconnect cannot resume UART; delayed command still rejected afterward", () => {
  const { sim, frame } = running(); sim.bleConnect(); sim.bleDisconnect();
  assert.equal(sim.snapshot().owner, "NONE");
  rejected(() => sim.receive(frame), "STALE_FENCE");
  assert.equal(sim.snapshot().simulatedUartOutputs, "DISABLED");
});
test("fresh acquisition and new user command are required after BLE release", () => {
  const { sim, frame } = running(); sim.bleConnect(); sim.bleDisconnect();
  rejected(() => acquire(sim), "RETIRED_SESSION");
  const grant = acquire(sim, "session-b");
  // Reusing even a fenced command ID is not a new user command.
  rejected(() => sim.receive(movement(grant, { commandId: frame.commandId })), "DUPLICATE_COMMAND");
  const fresh = acquire(sim, "session-c");
  const next = movement(fresh, { commandId: "command-b", deliveryId: "delivery-b" });
  sim.receive(next); sim.admit(next.commandId); sim.start(next.commandId);
  assert.equal(sim.snapshot().simulatedUartOutputs, "RAISE");
});
for (const key of ["commandId", "deliveryId"]) {
  test(`duplicate ${key} cannot restart an admitted/executing movement`, () => {
    const { sim, frame } = running();
    rejected(() => sim.receive({ ...frame, sequence: "2",
      ...(key === "commandId" ? { deliveryId: "different" } : { commandId: "different" }) }),
    key === "commandId" ? "DUPLICATE_COMMAND" : "DUPLICATE_DELIVERY");
    assert.equal(sim.snapshot().simulatedUartOutputs, "DISABLED");
    assert.equal(sim.snapshot().owner, "NONE");
    rejected(() => sim.start(frame.commandId));
  });
}
for (const patch of [{ sessionId: "wrong" }, { generation: "1" }, { bootId: "boot-old" },
  { grantId: "forged" }, { sequence: "0" }]) {
  test(`invalid admission fence ${Object.keys(patch)[0]} fails closed`, () => {
    const { sim } = fixture(), grant = acquire(sim);
    rejected(() => sim.receive(movement(grant, patch)));
    assert.equal(sim.snapshot().owner, "NONE");
    assert.equal(sim.snapshot().simulatedUartOutputs, "DISABLED");
  });
}
test("no movement without owner; wrong-direction controller frames cannot grant control", () => {
  const { sim } = fixture();
  rejected(() => sim.receive(sim.hello()), "WRONG_DIRECTION");
  const grant = acquire(sim);
  rejected(() => sim.receive(grant), "WRONG_DIRECTION");
  assert.equal(sim.snapshot().owner, "NONE");
  rejected(() => sim.receive(movement(grant)), "STALE_FENCE");
});
test("expired command is not admitted and accepted command cannot start late", () => {
  for (const phase of ["PENDING", "ACCEPTED"]) {
    const { sim, at } = fixture(), grant = acquire(sim), frame = movement(grant, { expiresAtTick: 5 });
    sim.receive(frame); if (phase === "ACCEPTED") sim.admit(frame.commandId);
    at(5); sim.tick();
    assert.equal(sim.snapshot().commands[0].status, phase === "PENDING" ? "EXPIRED" : "FAILED");
    rejected(() => sim.start(frame.commandId));
    assert.equal(sim.snapshot().simulatedUartOutputs, "DISABLED");
  }
});
test("late watchdog observation preserves pending expiration instead of inventing execution", () => {
  const { sim, at } = fixture(), grant = acquire(sim);
  sim.receive(movement(grant)); at(50); sim.tick();
  assert.equal(sim.snapshot().commands[0].status, "EXPIRED");
  assert.equal(sim.snapshot().owner, "NONE");
});
test("expired grant cannot admit a later command or be extended by heartbeat", () => {
  const { sim, at } = fixture(), grant = acquire(sim);
  at(9); const renewed = sim.receive(heartbeat(grant, "1"));
  assert.equal(renewed.expiresAtTick, grant.expiresAtTick);
  at(10); rejected(() => sim.receive(movement(renewed, { sequence: "2" })), "COMMAND_EXPIRED");
});
test("heartbeat freshness uses rotating challenge and monotonic sequence, not wall time", () => {
  const { sim, at } = fixture(), grant = acquire(sim);
  at(5); const next = sim.receive(heartbeat(grant, "1"));
  assert.notEqual(next.challengeId, grant.challengeId);
  assert.equal(next.heartbeatUntilTick, 25);
  rejected(() => sim.receive(heartbeat(grant, "2")), "INVALID_CHALLENGE");
  assert.equal(sim.snapshot().owner, "NONE");
});
test("heartbeat and command sequences share one ordered UART stream; BLE ack is absent", () => {
  const { sim } = fixture(), grant = acquire(sim);
  const next = sim.receive(heartbeat(grant, "2"));
  rejected(() => sim.receive(movement(next, { sequence: "2" })), "INVALID_SEQUENCE");
  assert.ok(!("lastAck" in sim.snapshot()));
});
test("heartbeat expiry disables UART outputs at the exact deadline", () => {
  const { sim, at } = running(); at(20); sim.tick();
  assert.equal(sim.snapshot().commands[0].reason, "SESSION_EXPIRED");
  assert.equal(sim.snapshot().simulatedUartOutputs, "DISABLED");
});
test("heartbeats never extend absolute session expiry", () => {
  const { sim, at } = fixture(); let grant = acquire(sim);
  for (let i = 1; i <= 9; i++) {
    at(i * 10); grant = sim.receive(heartbeat(grant, String(i)));
    assert.ok(grant.heartbeatUntilTick <= 100);
  }
  at(100); sim.tick(); assert.equal(sim.snapshot().owner, "NONE");
});
for (const event of ["communicationLost", "reboot", "release"]) {
  test(`${event} invalidates earlier permissions and never replays movement`, () => {
    const { sim, grant, frame } = running();
    if (event === "reboot") sim.reboot("boot-b");
    else if (event === "release") sim.receive({ ...header("release"), bootId: grant.bootId,
      generation: grant.generation, sessionId: grant.sessionId });
    else sim.communicationLost();
    assert.equal(sim.snapshot().owner, "NONE");
    rejected(() => sim.receive(frame), "STALE_FENCE");
    assert.equal(sim.snapshot().simulatedUartOutputs, "DISABLED");
  });
}
test("UART communication loss cannot seize BLE ownership", () => {
  const { sim } = fixture(); sim.bleConnect(); sim.communicationLost();
  assert.equal(sim.snapshot().owner, "BLE");
});
test("reused ESP boot identity is rejected", () => {
  const { sim } = fixture(); sim.reboot("boot-b"); rejected(() => sim.reboot("boot-a"), "INVALID_BOOT_ID");
});
for (const time of [-1, NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER]) {
  test(`unavailable/unsafe clock ${time} stops movement and fences permissions`, () => {
    const { sim, at } = running(); at(time);
    rejected(() => sim.tick(), "CLOCK_UNAVAILABLE"); at(0);
    assert.equal(sim.snapshot().owner, "NONE");
    assert.equal(sim.snapshot().simulatedUartOutputs, "DISABLED");
  });
}
test("backwards or throwing clock fails closed, including during BLE takeover", () => {
  const { sim, at } = running(); at(2); sim.tick(); at(1);
  rejected(() => sim.bleConnect(), "CLOCK_UNAVAILABLE"); at(2);
  assert.equal(sim.snapshot().owner, "BLE");
  let broken = false;
  const other = new MotorSimulation(() => { if (broken) throw Error("not exposed"); return 0; }, "boot", limits);
  const grant = acquire(other); other.receive(movement(grant)); other.admit("command-a"); other.start("command-a");
  broken = true; rejected(() => other.tick(), "CLOCK_UNAVAILABLE"); broken = false;
  assert.equal(other.snapshot().simulatedUartOutputs, "DISABLED");
});
test("timed/unknown/estimated completion stays unverified and never resumes", () => {
  for (const evidence of [{ kind: "UNKNOWN" }, { kind: "ESTIMATED_POSITION", fraction: 1 },
    { kind: "OUTPUTS_DISABLED" }, { kind: "TIMER_COMPLETED" }]) {
    const { sim, frame } = running();
    const command = sim.complete(frame.commandId, evidence);
    assert.equal(command.status, "FAILED"); assert.equal(command.reason, "POSITION_UNVERIFIED");
    assert.equal(command.outcome, "UNKNOWN");
    assert.equal(sim.snapshot().physicalPosition, "UNKNOWN");
    assert.equal(sim.snapshot().physicallyStationary, null);
    assert.equal(sim.snapshot().simulatedUartOutputs, "DISABLED");
  }
});
test("record capacity never blocks disabling UART via STOP", () => {
  const { sim } = fixture({ ...limits, maxRecords: 1 }), grant = acquire(sim), frame = movement(grant);
  sim.receive(frame); sim.admit(frame.commandId); sim.start(frame.commandId);
  rejected(() => sim.receive(stop(grant)), "CAPACITY_EXHAUSTED");
  assert.equal(sim.snapshot().simulatedUartOutputs, "DISABLED");
});
test("second pending movement and grant reuse are rejected without drive", () => {
  const { sim } = fixture(), grant = acquire(sim);
  sim.receive(movement(grant));
  rejected(() => sim.receive(movement(grant, { commandId: "c2", deliveryId: "d2", sequence: "2" })), "MOVEMENT_BUSY");
  assert.equal(sim.snapshot().simulatedUartOutputs, "DISABLED");
});
test("simulator validates complete runtime limits without hardware defaults", () => {
  for (const patch of [{ heartbeatMs: 0 }, { grantMs: 21 }, { sessionMs: 10 },
    { sessionMs: Infinity }, { maxRecords: 0 }, { maxRecords: 1.5 }, { extra: true },
    { heartbeatMs: undefined }, { sessionMs: Number.MAX_SAFE_INTEGER }]) {
    rejected(() => new MotorSimulation(() => 1, "boot", { ...limits, ...patch }));
  }
  for (const value of [null, {}, [], "wrong"])
    rejected(() => new MotorSimulation(() => 0, "boot", value));
});
test("snapshots and stored records cannot be mutated by callers", () => {
  const { sim } = running(), state = sim.snapshot();
  assert.throws(() => { state.commands[0].status = "CONFIRMED"; }, TypeError);
  assert.throws(() => state.commands.pop(), TypeError);
  assert.equal(sim.snapshot().commands[0].status, "EXECUTING");
});

const sampleGrant = {
  ...header("grant"), bootId: "boot-a", generation: "0", sessionId: "session-a",
  grantId: "grant-a", challengeId: "challenge-a", expiresAtTick: 10,
  heartbeatUntilTick: 20, sessionUntilTick: 100,
};
const samples = [
  { ...header("hello"), bootId: "boot-a", generation: "0" },
  { ...header("acquire"), bootId: "boot-a", generation: "0", sessionId: "session-a" },
  sampleGrant, heartbeat(sampleGrant, "1"), movement(sampleGrant),
  { ...header("event"), bootId: "boot-a", generation: "0", sessionId: "session-a",
    eventId: "event-a", commandId: "command-a", deliveryId: "delivery-a", sequence: "1", event: "ACCEPTED" },
  { ...header("release"), bootId: "boot-a", generation: "0", sessionId: "session-a" },
];
for (const frame of samples) {
  test(`protocol ${frame.kind} exact schema and round trip`, () => {
    assert.deepEqual(validateFrame(frame), frame);
    const result = new FrameDecoder().push(encodeFrame(frame));
    assert.deepEqual(result.frames, [frame]); assert.deepEqual(result.errors, []);
    for (const key of Object.keys(frame)) {
      const missing = { ...frame }; delete missing[key]; rejected(() => validateFrame(missing));
    }
    rejected(() => validateFrame({ ...frame, unexpected: "field" }));
  });
}
test("protocol accepts valid STOP only with a null grant", () => {
  assert.equal(validateFrame(stop(sampleGrant)).action, "STOP");
  rejected(() => validateFrame(stop(sampleGrant, { grantId: "grant-a" })), "INVALID_STOP_GRANT");
});
test("protocol rejects wrong version/types/fences, unsafe numeric fields and invalid actions", () => {
  for (const patch of [{ v: 2 }, { v: "1" }, { type: "sensor" }, { kind: "constructor" },
    { bootId: "" }, { sessionId: "contains space" }, { action: "UP" }, { expiresAtTick: NaN },
    { expiresAtTick: Infinity }, { expiresAtTick: -1 }, { expiresAtTick: 1.5 },
    { expiresAtTick: Number.MAX_SAFE_INTEGER + 1 }, { expiresAtTick: "10" }, { grantId: null }])
    rejected(() => validateFrame(movement(sampleGrant, patch)));
  for (const value of [null, [], "frame", 1, new Date()])
    rejected(() => validateFrame(value));
});
test("protocol enforces canonical unsigned counters and preserves uint64 precision", () => {
  for (const value of ["01", "-1", "1.0", "1e3", "18446744073709551616", 1, 1n, null])
    rejected(() => validateFrame(movement(sampleGrant, { sequence: value })));
  const frame = movement(sampleGrant, { sequence: "18446744073709551615", generation: "9007199254740993" });
  assert.deepEqual(decodeFrame(JSON.stringify(frame)), frame);
});
test("malformed JSON, duplicate escaped fields, nesting and nonfinite JSON fail safely", () => {
  for (const text of ["", "{", "[]", "null", '{"a":NaN}', '{"a":Infinity}', '{"a":1e999}',
    '{"type":"control","type":"sensor"}', '{"type":"control","\\u0074ype":"sensor"}',
    '{"a":{}}', '{"a":[]}', '{"a":1,}', '{"a":"unterminated}', '{"a":"\\x00"}',
    '{"a":true} trailing', '{"a":false}{}', '{"__proto__":null}', '{"a":"line\nbreak"}'])
    rejected(() => decodeFrame(text));
});
test("getters, symbols and prototype objects cannot bypass strict runtime shape validation", () => {
  const getter = { ...movement(sampleGrant) };
  Object.defineProperty(getter, "kind", { get() { throw new Error("must not execute"); } });
  rejected(() => validateFrame(getter));
  rejected(() => validateFrame({ ...movement(sampleGrant), [Symbol("extra")]: true }));
  rejected(() => validateFrame(Object.create(movement(sampleGrant))));
});
test("fragmented frames preserve partial bytes at every split and across read timeouts", () => {
  const bytes = encodeFrame(movement(sampleGrant));
  for (let split = 1; split < bytes.length; split++) {
    const decoder = new FrameDecoder();
    assert.deepEqual(decoder.push(bytes.slice(0, split)), { frames: [], errors: [] });
    assert.deepEqual(decoder.push(new Uint8Array()), { frames: [], errors: [] });
    assert.deepEqual(decoder.push(bytes.slice(split)), { frames: [movement(sampleGrant)], errors: [] });
  }
});
test("one-byte fragments, multiple frames, CRLF and absent final newline are handled", () => {
  const decoder = new FrameDecoder(), bytes = encodeFrame(sampleGrant);
  const frames = [];
  for (const byte of bytes) frames.push(...decoder.push(new Uint8Array([byte])).frames);
  assert.deepEqual(frames, [sampleGrant]);
  const lines = new TextEncoder().encode(JSON.stringify(samples[0]) + "\r\n" + JSON.stringify(samples[1]) + "\n");
  assert.deepEqual(new FrameDecoder().push(lines).frames, samples.slice(0, 2));
  assert.equal(new FrameDecoder().push(bytes.slice(0, -1)).frames.length, 0);
});
test("oversized and malformed frames are bounded, discarded, then resynchronize at LF", () => {
  const decoder = new FrameDecoder();
  assert.deepEqual(decoder.push(new Uint8Array(MAX_FRAME_BYTES + 50).fill(65)).errors, ["FRAME_TOO_LARGE"]);
  const valid = encodeFrame(samples[0]), joined = new Uint8Array(valid.length + 1);
  joined[0] = 10; joined.set(valid, 1);
  assert.deepEqual(decoder.push(joined).frames, [samples[0]]);
  rejected(() => decodeFrame(" ".repeat(MAX_FRAME_BYTES + 1)), "FRAME_TOO_LARGE");
  const broken = new TextEncoder().encode("{invalid}\n" + JSON.stringify(samples[0]) + "\n");
  const result = new FrameDecoder().push(broken);
  assert.equal(result.errors.length, 1); assert.deepEqual(result.frames, [samples[0]]);
});
test("invalid UTF8 and telemetry never become actionable control; reset drops old fragments", () => {
  const result = new FrameDecoder().push(new Uint8Array([0xc3, 0x28, 10]));
  assert.deepEqual(result.errors, ["INVALID_UTF8"]);
  rejected(() => decodeFrame('{"type":"sensor","temperature":25}'));
  const decoder = new FrameDecoder(), bytes = encodeFrame(samples[0]);
  decoder.push(bytes.slice(0, 20)); decoder.reset();
  assert.equal(decoder.push(bytes.slice(20)).frames.length, 0);
  assert.deepEqual(decoder.push(bytes).frames, [samples[0]]);
});
test("byte-stream corruption fences executing UART and discards later acquire frames in the batch", () => {
  const { sim } = running();
  const request = { ...header("acquire"), bootId: "boot-a", generation: "1", sessionId: "session-b" };
  const bytes = new TextEncoder().encode("{malformed}\n" + JSON.stringify(request) + "\n");
  rejected(() => sim.receiveBytes(bytes), "CONTROL_STREAM_INVALID");
  assert.equal(sim.snapshot().owner, "NONE");
  assert.equal(sim.snapshot().simulatedUartOutputs, "DISABLED");
  assert.equal(sim.snapshot().commands[0].reason, "COMMUNICATION_LOST");
});
test("fragmented control receive admits no partial frame; timeouts enforce heartbeat expiry", () => {
  const { sim, at } = fixture(), grant = acquire(sim), bytes = encodeFrame(movement(grant));
  assert.deepEqual(sim.receiveBytes(bytes.slice(0, 20)), []);
  assert.equal(sim.snapshot().commands.length, 0);
  assert.equal(sim.receiveBytes(bytes.slice(20))[0].status, "PENDING");
  sim.admit("command-a"); sim.start("command-a"); at(20);
  sim.receiveBytes(new Uint8Array());
  assert.equal(sim.snapshot().simulatedUartOutputs, "DISABLED");
});
test("BLE fencing resets partial control bytes and malformed UART cannot override BLE", () => {
  const { sim } = fixture(), grant = acquire(sim), bytes = encodeFrame(movement(grant));
  sim.receiveBytes(bytes.slice(0, 10)); sim.bleConnect(); sim.bleDisconnect();
  rejected(() => sim.receiveBytes(bytes.slice(10)), "CONTROL_STREAM_INVALID");
  sim.bleConnect();
  rejected(() => sim.receiveBytes(new TextEncoder().encode("{bad}\n")), "CONTROL_STREAM_INVALID");
  assert.equal(sim.snapshot().owner, "BLE");
});
