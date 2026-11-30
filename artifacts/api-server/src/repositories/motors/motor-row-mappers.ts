import {
  exactObject, isId, isTick, isCounter, isAction, isStatus, requireSafe,
  validateEvidence, createCommand, transition, fail,
} from "../../services/motors/simulation/model";
import { validateFrame } from "../../services/motors/simulation/protocol";
import { ControllerDraft } from "../../services/motors/simulated-backend/controller";
import { MotorSimulation } from "../../services/motors/simulation/arbiter";
import {
  canonical, type DeviceState, type StoredCommand, type Target, type CreationReceipt,
} from "../../services/motors/simulated-backend/types";
import type { MotorPostgresOptions } from "./motor-postgres-options";

function valid(x: unknown): asserts x { requireSafe(x, "CORRUPT_MOTOR_STORAGE"); }
export function emptyState(): DeviceState {
  return { counter: 0, lastTick: 0, controller: null, commands: new Map(), events: [],
    sessions: new Map(), idempotency: new Map(), deviceEvents: new Map() };
}
export function safeBigint(value: unknown): number {
  valid(typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value));
  const n = Number(value); valid(isTick(n) && BigInt(value) === BigInt(n)); return n;
}
export function jsonValue(value: unknown, maxBytes: number): void {
  function walk(x: unknown, depth: number): void {
    valid(depth <= 32);
    if (x === null || typeof x === "string" || typeof x === "boolean") return;
    if (typeof x === "number") { valid(Number.isFinite(x) && Number.isSafeInteger(x)); return; }
    valid(x && typeof x === "object");
    if (Array.isArray(x)) { for (const v of x) walk(v, depth + 1); return; }
    valid(Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null);
    for (const key of Reflect.ownKeys(x)) {
      valid(typeof key === "string");
      const d = Object.getOwnPropertyDescriptor(x, key);
      valid(d && Object.hasOwn(d, "value")); walk(d.value, depth + 1);
    }
  }
  walk(value, 0); valid(Buffer.byteLength(JSON.stringify(value)) <= maxBytes);
}
function targetMatch(value: unknown, target: Target): void {
  exactObject(value, ["environment", "poolScope", "safetyNetDeviceId"]);
  valid(canonical(value) === canonical(target));
}
function command(value: StoredCommand, target: Target): void {
  exactObject(value, ["target", "piDeviceId", "actor", "sessionId", "bootId", "generation", "version", "state"]);
  targetMatch(value.target, target);
  exactObject(value.actor, ["kind", "id", "environment", "poolScope"]);
  valid(value.actor.kind === "USER" && isId(value.actor.id) &&
    value.actor.environment === target.environment && value.actor.poolScope === target.poolScope &&
    isId(value.piDeviceId) && value.piDeviceId !== target.safetyNetDeviceId &&
    isId(value.sessionId) && isId(value.bootId) && isCounter(value.generation) &&
    isTick(value.version) && value.version > 0);
  const s = value.state;
  exactObject(s, ["simulationOnly", "id", "deliveryId", "action", "status", "createdAtTick",
    "updatedAtTick", "expiresAtTick", "outcome", "reason"]);
  valid(s.simulationOnly === true && isId(s.id) && isId(s.deliveryId) && isAction(s.action) &&
    isStatus(s.status) && [s.createdAtTick, s.updatedAtTick, s.expiresAtTick].every(isTick) &&
    s.createdAtTick <= s.updatedAtTick && s.createdAtTick < s.expiresAtTick &&
    (s.reason === null || isId(s.reason)));
  // Exercise Stage 1's actual command validator, including terminal commands.
  // For terminal states, transition() validates BEFORE rejecting the transition.
  try { transition(s, "FAILED", s.updatedAtTick); }
  catch (e) { valid((e as { code?: string }).code === "INVALID_TRANSITION"); }
}
function metadata(c: StoredCommand): unknown {
  const { version: _v, state, ...rest } = c;
  return { ...rest, id: state.id, deliveryId: state.deliveryId, action: state.action,
    createdAtTick: state.createdAtTick, expiresAtTick: state.expiresAtTick };
}
function receipt(value: CreationReceipt, current: StoredCommand, target: Target): void {
  exactObject(value, ["simulationOnly", "command"]);
  valid(value.simulationOnly === true); command(value.command, target);
  valid(canonical(metadata(value.command)) === canonical(metadata(current)) &&
    value.command.version <= current.version);
}
/** Audit persisted session projections against actual Stage 1 outputs. This
 * dispatches existing methods; it does not implement a second arbiter/lifecycle. */
function journalSessions(state: DeviceState): void {
  if (!state.controller) return;
  const j = state.controller;
  let tick = j.initialTick;
  const sim = new MotorSimulation(() => tick, j.initialBootId, j.limits);
  const grants = new Map<string, unknown>(), sequences = new Map<string, string>();
  for (const step of j.steps) {
    tick = step.atTick; const op = step.operation;
    let result: unknown;
    try {
      switch (op.kind) {
        case "receive": result = sim.receive(op.frame); break;
        case "admit": result = sim.admit(op.commandId); break;
        case "start": result = sim.start(op.commandId); break;
        case "complete": result = sim.complete(op.commandId, op.evidence); break;
        case "reboot": result = sim.reboot(op.bootId); break;
        default: result = sim[op.kind]();
      }
      if (op.kind === "receive") {
        if (op.frame.kind === "acquire") sequences.set(op.frame.sessionId, "0");
        if (op.frame.kind === "command" || op.frame.kind === "heartbeat")
          sequences.set(op.frame.sessionId, op.frame.sequence);
        if ((result as { kind?: string })?.kind === "grant")
          grants.set(op.frame.sessionId, result);
      }
    } catch { /* ControllerDraft already verified each recorded rejection. */ }
  }
  valid(grants.size === state.sessions.size);
  const eventSequences = new Map<string, bigint>();
  for (const event of state.events) {
    if (event.kind !== "DEVICE_EVENT") continue;
    const frame = JSON.parse(state.deviceEvents.get(event.deviceEventId!)!.fingerprint).frame;
    const previous = eventSequences.get(frame.sessionId) ?? 0n;
    valid(BigInt(frame.sequence) > previous);
    eventSequences.set(frame.sessionId, BigInt(frame.sequence));
  }
  for (const [id, s] of state.sessions) {
    valid(canonical(s.grant) === canonical(grants.get(id)) && s.uartSequence === sequences.get(id));
    valid(s.eventSequence === (eventSequences.get(id) ?? 0n).toString());
  }
}
export function validateState(state: DeviceState, target: Target, options: MotorPostgresOptions): void {
  exactObject(state, ["counter", "lastTick", "controller", "commands", "events",
    "sessions", "idempotency", "deviceEvents"]);
  valid(isTick(state.counter) && isTick(state.lastTick));
  for (const map of [state.commands, state.sessions, state.idempotency, state.deviceEvents])
    valid(map instanceof Map && map.size <= options.limits.maxRows);
  valid(Array.isArray(state.events) && state.events.length <= options.limits.maxRows);
  if (state.controller !== null) {
    const j = state.controller;
    jsonValue(j, options.limits.maxJsonBytes);
    exactObject(j, ["initialBootId", "initialTick", "limits", "steps"]);
    valid(isId(j.initialBootId) && isTick(j.initialTick) && j.initialTick <= state.lastTick &&
      Array.isArray(j.steps) && j.steps.length <= options.limits.maxJournalSteps);
    let tick = j.initialTick;
    for (const step of j.steps) {
      exactObject(step, ["atTick", "operation", "error"]);
      valid(isTick(step.atTick) && step.atTick >= tick && step.atTick <= state.lastTick &&
        (step.error === null || isId(step.error))); tick = step.atTick;
      const op = step.operation;
      valid(op && typeof op === "object");
      switch (op.kind) {
        case "receive": {
          exactObject(op, ["kind", "frame"]); const frame = validateFrame(op.frame);
          valid(["acquire", "command", "heartbeat", "release"].includes(frame.kind)); break;
        }
        case "admit": case "start":
          exactObject(op, ["kind", "commandId"]); valid(isId(op.commandId)); break;
        case "complete":
          exactObject(op, ["kind", "commandId", "evidence"]);
          valid(isId(op.commandId)); validateEvidence(op.evidence);
          // Stage 2 does not admit physical endpoint reports.
          valid(op.evidence.kind !== "PHYSICAL_ENDPOINT"); break;
        case "reboot": exactObject(op, ["kind", "bootId"]); valid(isId(op.bootId)); break;
        case "tick": case "bleConnect": case "bleDisconnect": case "communicationLost":
          exactObject(op, ["kind"]); break;
        default: valid(false);
      }
    }
    const reconstructed = new ControllerDraft(structuredClone(state), state.lastTick, false).sim.snapshot();
    valid(reconstructed.commands.length === state.commands.size);
    for (const c of reconstructed.commands)
      valid(canonical(c) === canonical(state.commands.get(c.id)?.state));
    const active = [...state.sessions.values()].filter(s => s.active);
    valid(reconstructed.owner === "UART" ?
      active.length === 1 && active[0].id === reconstructed.sessionId : active.length === 0);
  } else valid(state.commands.size === 0 && state.sessions.size === 0 && state.events.length === 0);
  for (const [id, c] of state.commands) {
    jsonValue(c, options.limits.maxJsonBytes); command(c, target); valid(id === c.state.id);
    const s = state.sessions.get(c.sessionId);
    valid(s && s.piDeviceId === c.piDeviceId && s.bootId === c.bootId && s.generation === c.generation);
  }
  for (const [id, s] of state.sessions) {
    jsonValue(s, options.limits.maxJsonBytes);
    exactObject(s, ["id", "piDeviceId", "bootId", "generation", "active", "grant", "uartSequence", "eventSequence"]);
    valid(isId(id) && id === s.id && isId(s.piDeviceId) && typeof s.active === "boolean" &&
      isId(s.bootId) && isCounter(s.generation) && isCounter(s.uartSequence) && isCounter(s.eventSequence));
    const g = validateFrame(s.grant);
    valid(g.kind === "grant" && g.bootId === s.bootId && g.sessionId === id && g.generation === s.generation);
  }
  const ids = new Set(), versions = new Map<string, number>();
  const historyState = new Map<string, StoredCommand["state"]>();
  let lastTick = 0;
  for (const e of state.events) {
    jsonValue(e, options.limits.maxJsonBytes);
    exactObject(e, ["id", "commandId", "kind", "atTick", "from", "to", "reason", "deviceEventId"]);
    valid(isId(e.id) && !ids.has(e.id) && state.commands.has(e.commandId) &&
      ["CREATED", "STATE_CHANGED", "DEVICE_EVENT"].includes(e.kind) &&
      isTick(e.atTick) && e.atTick >= lastTick && e.atTick <= state.lastTick &&
      isStatus(e.to) && (e.reason === null || isId(e.reason)));
    ids.add(e.id); lastTick = e.atTick;
    const version = versions.get(e.commandId) ?? 0;
    if (e.kind === "CREATED") {
      valid(version === 0 && e.from === null && e.deviceEventId === null);
      const r = [...state.idempotency.values()].find(r => r.receipt.command.state.id === e.commandId);
      valid(r); historyState.set(e.commandId, r.receipt.command.state);
      valid(e.to === r.receipt.command.state.status && e.reason === r.receipt.command.state.reason &&
        e.atTick === r.receipt.command.state.createdAtTick);
    }
    else valid(version > 0 && isStatus(e.from));
    if (e.kind !== "DEVICE_EVENT") {
      if (e.kind === "STATE_CHANGED") {
        const prior = historyState.get(e.commandId); valid(prior && e.from === prior.status);
        const next = e.to === "FAILED" ? fail(prior,e.atTick,e.reason!) : transition(prior,e.to,e.atTick);
        valid(next.reason === e.reason); historyState.set(e.commandId,next);
      }
      valid(e.deviceEventId === null); versions.set(e.commandId, version + 1);
    } else {
      valid(isId(e.deviceEventId));
      const r = state.deviceEvents.get(e.deviceEventId);
      valid(r); receipt(r.receipt, state.commands.get(e.commandId)!, target);
      valid(r.receipt.command.version === version && r.receipt.command.state.status === e.to &&
        r.receipt.command.state.updatedAtTick <= e.atTick &&
        (e.from === e.to || r.receipt.command.state.updatedAtTick === e.atTick) &&
        r.receipt.command.state.reason === e.reason &&
        canonical(r.receipt.command.state) === canonical(historyState.get(e.commandId)));
    }
  }
  for (const [id, c] of state.commands) valid(versions.get(id) === c.version &&
    canonical(historyState.get(id)) === canonical(c.state));
  valid(state.idempotency.size === state.commands.size);
  const creationIds = new Set<string>();
  for (const [key, r] of state.idempotency) {
    jsonValue(r, options.limits.maxJsonBytes); exactObject(r, ["fingerprint", "receipt"]);
    const c = state.commands.get(r.receipt?.command?.state?.id); valid(c);
    receipt(r.receipt, c, target); valid(!creationIds.has(c.state.id)); creationIds.add(c.state.id);
    const parsed = JSON.parse(r.fingerprint);
    exactObject(parsed, ["actor", "target", "association", "request"]);
    const request = parsed.request;
    exactObject(request, ["action", "idempotencyKey", "expectedSessionId", "expectedBootId", "expectedGeneration"]);
    valid(isId(request.idempotencyKey) && key === canonical(["USER", c.actor.id, request.idempotencyKey]) &&
      canonical(parsed) === r.fingerprint && canonical(parsed) === canonical({
        actor: c.actor, target, association: { ...target, piDeviceId: c.piDeviceId },
        request: { action: c.state.action, idempotencyKey: request.idempotencyKey,
          expectedSessionId: c.state.action === "STOP" ? null : c.sessionId,
          expectedBootId: c.state.action === "STOP" ? null : c.bootId,
          expectedGeneration: c.state.action === "STOP" ? null : c.generation },
      }));
    let initial = createCommand(c.state.id, c.state.deliveryId, c.state.action,
      c.state.createdAtTick, c.state.expiresAtTick);
    if (c.state.action === "STOP") {
      initial = transition(initial, "ACCEPTED", initial.createdAtTick);
      initial = transition(initial, "CONFIRMED", initial.createdAtTick, { kind: "OUTPUTS_DISABLED" });
    }
    valid(r.receipt.command.version === 1 && canonical(r.receipt.command.state) === canonical(initial));
  }
  valid(state.deviceEvents.size === state.events.filter(e => e.kind === "DEVICE_EVENT").length);
  for (const [id, r] of state.deviceEvents) {
    jsonValue(r, options.limits.maxJsonBytes); exactObject(r, ["fingerprint", "receipt"]);
    const p = JSON.parse(r.fingerprint);
    exactObject(p, ["actor", "association", "frame"]);
    const c = state.commands.get(r.receipt?.command?.state?.id); valid(c);
    const f = validateFrame(p.frame), session = state.sessions.get(c.sessionId)!;
    valid(f.kind === "event" && f.eventId === id && f.commandId === c.state.id &&
      f.deliveryId === c.state.deliveryId && f.bootId === c.bootId && f.generation === c.generation &&
      f.sessionId === c.sessionId && BigInt(f.sequence) <= BigInt(session.eventSequence) &&
      canonical(p) === r.fingerprint && canonical(p.actor) === canonical({
        kind: "DEVICE", id: c.piDeviceId, environment: target.environment, poolScope: target.poolScope,
      }) && canonical(p.association) === canonical({ ...target, piDeviceId: c.piDeviceId }));
    const status = r.receipt.command.state.status;
    valid(f.event === "REJECTED" ? ["FAILED","EXPIRED"].includes(status) :
      status === (f.event === "ACCEPTED" ? "ACCEPTED" : f.event === "EXECUTING" ? "EXECUTING" : "FAILED"));
  }
  journalSessions(state);
  for (const id of [...state.commands.keys(), ...[...state.commands.values()].map(c => c.state.deliveryId),
    ...state.events.map(e => e.id)]) {
    valid(/^(command|delivery|history)-[1-9][0-9]*$/.test(id) &&
      BigInt(id.slice(id.indexOf("-") + 1)) <= BigInt(state.counter));
  }
}
export function unchangedRecords(before: DeviceState, after: DeviceState): void {
  valid(after.counter >= before.counter && after.lastTick >= before.lastTick &&
    after.events.length >= before.events.length &&
    canonical(after.events.slice(0, before.events.length)) === canonical(before.events));
  for (const key of ["idempotency", "deviceEvents"] as const)
    for (const [id, v] of before[key]) valid(canonical(v) === canonical(after[key].get(id)));
  for (const [id, c] of before.commands) {
    const next = after.commands.get(id);
    valid(next && canonical(metadata(c)) === canonical(metadata(next)));
    if (canonical(next) !== canonical(c)) {
      valid(next.version === c.version + 1);
      const expected = next.state.status === "FAILED" ? fail(c.state, next.state.updatedAtTick, next.state.reason!) :
        transition(c.state, next.state.status, next.state.updatedAtTick);
      valid(canonical(expected) === canonical(next.state));
    }
  }
  for (const [id, s] of before.sessions) {
    const next = after.sessions.get(id);
    valid(next && next.piDeviceId === s.piDeviceId && next.bootId === s.bootId &&
      next.generation === s.generation && (s.active || !next.active) &&
      BigInt(next.uartSequence) >= BigInt(s.uartSequence) && BigInt(next.eventSequence) >= BigInt(s.eventSequence));
  }
  if (before.controller) valid(after.controller &&
    canonical({ ...before.controller, steps: [] }) === canonical({ ...after.controller, steps: [] }) &&
    canonical(after.controller.steps.slice(0, before.controller.steps.length)) === canonical(before.controller.steps));
}
