/** Pure simulation contracts. No actuator, transport, environment or clock access. */
export const ACTIONS = Object.freeze(["RAISE", "LOWER", "STOP"] as const);
export const STATUSES = Object.freeze(["PENDING", "ACCEPTED", "EXECUTING", "CONFIRMED", "FAILED", "EXPIRED"] as const);
export type Action = typeof ACTIONS[number];
export type Status = typeof STATUSES[number];
export type Owner = "NONE" | "UART" | "BLE";
export type Outcome = "UNKNOWN" | "OUTPUTS_DISABLED" | "VERIFIED_RAISED" | "VERIFIED_LOWERED";

export class SimulationError extends Error {
  constructor(readonly code: string) {
    super(code); // Never include raw frames, credentials or caller-provided text.
    this.name = "SimulationError";
  }
}
export function requireSafe(condition: unknown, code = "INVALID_INPUT"): asserts condition {
  if (!condition) throw new SimulationError(code);
}
export function exactObject(value: unknown, keys: readonly string[]): asserts value is Record<string, unknown> {
  requireSafe(value !== null && typeof value === "object" && !Array.isArray(value));
  const prototype = Object.getPrototypeOf(value);
  requireSafe(prototype === Object.prototype || prototype === null);
  const own = Reflect.ownKeys(value);
  requireSafe(own.length === keys.length && own.every(key => typeof key === "string" && keys.includes(key)));
  requireSafe(keys.every(key => Object.getOwnPropertyDescriptor(value, key)?.get === undefined &&
    Object.hasOwn(Object.getOwnPropertyDescriptor(value, key) ?? {}, "value")));
}
export function isId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(value);
}
/** Canonical unsigned 64-bit decimal wire value; never coerce through Number. */
export function isCounter(value: unknown): value is string {
  return typeof value === "string" && /^(0|[1-9][0-9]{0,19})$/.test(value) &&
    BigInt(value) <= 18446744073709551615n;
}
export function isTick(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
export function isAction(value: unknown): value is Action {
  return ACTIONS.includes(value as Action);
}
export function isStatus(value: unknown): value is Status {
  return STATUSES.includes(value as Status);
}
export type Evidence =
  | Readonly<{ kind: "UNKNOWN" }>
  | Readonly<{ kind: "OUTPUTS_DISABLED" }>
  | Readonly<{ kind: "ESTIMATED_POSITION"; fraction: number }>
  | Readonly<{ kind: "PHYSICAL_ENDPOINT"; endpoint: "RAISED" | "LOWERED"; verified: true }>;

export function validateEvidence(value: unknown): asserts value is Evidence {
  requireSafe(value !== null && typeof value === "object");
  const kind = Object.getOwnPropertyDescriptor(value, "kind")?.value;
  switch (kind) {
    case "UNKNOWN":
    case "OUTPUTS_DISABLED":
      exactObject(value, ["kind"]); return;
    case "ESTIMATED_POSITION":
      exactObject(value, ["kind", "fraction"]);
      requireSafe(typeof value.fraction === "number" && Number.isFinite(value.fraction) &&
        value.fraction >= 0 && value.fraction <= 1); return;
    case "PHYSICAL_ENDPOINT":
      exactObject(value, ["kind", "endpoint", "verified"]);
      requireSafe(["RAISED", "LOWERED"].includes(value.endpoint as string) && value.verified === true); return;
    default: throw new SimulationError("INVALID_EVIDENCE");
  }
}
export type Command = Readonly<{
  simulationOnly: true;
  id: string;
  deliveryId: string;
  action: Action;
  status: Status;
  createdAtTick: number;
  updatedAtTick: number;
  expiresAtTick: number;
  outcome: Outcome;
  reason: string | null;
}>;

export const TRANSITIONS: Readonly<Record<Status, readonly Status[]>> = Object.freeze({
  PENDING: Object.freeze(["ACCEPTED", "FAILED", "EXPIRED"] as Status[]),
  ACCEPTED: Object.freeze(["EXECUTING", "CONFIRMED", "FAILED"] as Status[]),
  EXECUTING: Object.freeze(["CONFIRMED", "FAILED"] as Status[]),
  CONFIRMED: Object.freeze([] as Status[]),
  FAILED: Object.freeze([] as Status[]),
  EXPIRED: Object.freeze([] as Status[]),
});
export function terminal(command: Command): boolean {
  return ["CONFIRMED", "FAILED", "EXPIRED"].includes(command.status);
}
function validateCommand(command: Command): void {
  exactObject(command, ["simulationOnly", "id", "deliveryId", "action", "status",
    "createdAtTick", "updatedAtTick", "expiresAtTick", "outcome", "reason"]);
  requireSafe(command.simulationOnly === true && isId(command.id) && isId(command.deliveryId) &&
    isAction(command.action) && isStatus(command.status), "INVALID_COMMAND");
  requireSafe([command.createdAtTick, command.updatedAtTick, command.expiresAtTick].every(isTick) &&
    command.createdAtTick <= command.updatedAtTick && command.createdAtTick < command.expiresAtTick,
  "INVALID_COMMAND");
  requireSafe(command.reason === null || isId(command.reason), "INVALID_COMMAND");
  requireSafe(command.action !== "STOP" || command.status !== "EXECUTING", "INVALID_COMMAND");
  const expected = command.status !== "CONFIRMED" ? "UNKNOWN" : command.action === "STOP" ?
    "OUTPUTS_DISABLED" : command.action === "RAISE" ? "VERIFIED_RAISED" : "VERIFIED_LOWERED";
  requireSafe(command.outcome === expected, "INVALID_COMMAND");
  requireSafe(!["ACCEPTED", "EXECUTING"].includes(command.status) ||
    command.updatedAtTick < command.expiresAtTick, "INVALID_COMMAND");
  requireSafe(command.status !== "EXPIRED" || command.updatedAtTick >= command.expiresAtTick, "INVALID_COMMAND");
}
export function createCommand(
  id: string, deliveryId: string, action: Action, now: number, expiresAtTick: number,
): Command {
  requireSafe(isId(id) && isId(deliveryId) && isAction(action) && isTick(now) && isTick(expiresAtTick));
  requireSafe(expiresAtTick > now, "COMMAND_EXPIRED");
  return Object.freeze({
    simulationOnly: true, id, deliveryId, action, status: "PENDING",
    createdAtTick: now, updatedAtTick: now, expiresAtTick, outcome: "UNKNOWN", reason: null,
  });
}
export function transition(
  command: Command, to: Status, now: number, evidence: Evidence = { kind: "UNKNOWN" },
): Command {
  validateCommand(command);
  requireSafe(isStatus(command.status) && isStatus(to) &&
    TRANSITIONS[command.status].includes(to), "INVALID_TRANSITION");
  requireSafe(isTick(now) && now >= command.updatedAtTick, "INVALID_EVENT_ORDER");
  validateEvidence(evidence);
  if (to === "ACCEPTED") requireSafe(now < command.expiresAtTick, "COMMAND_EXPIRED");
  if (to === "EXECUTING") {
    requireSafe(command.action !== "STOP", "INVALID_TRANSITION");
    requireSafe(now < command.expiresAtTick, "COMMAND_EXPIRED");
  }
  if (to === "EXPIRED") requireSafe(now >= command.expiresAtTick, "NOT_EXPIRED");
  let outcome: Outcome = "UNKNOWN";
  if (to === "CONFIRMED") {
    if (command.action === "STOP") {
      requireSafe(evidence.kind === "OUTPUTS_DISABLED", "INSUFFICIENT_EVIDENCE");
      outcome = "OUTPUTS_DISABLED"; // NOT physical stationary or physical position.
    } else {
      requireSafe(command.status === "EXECUTING", "INVALID_TRANSITION");
      requireSafe(evidence.kind === "PHYSICAL_ENDPOINT" &&
        evidence.endpoint === (command.action === "RAISE" ? "RAISED" : "LOWERED"),
      "INSUFFICIENT_EVIDENCE");
      outcome = command.action === "RAISE" ? "VERIFIED_RAISED" : "VERIFIED_LOWERED";
    }
  }
  return Object.freeze({ ...command, status: to, updatedAtTick: now, outcome,
    reason: to === "EXPIRED" ? "COMMAND_EXPIRED" : null });
}
export function fail(command: Command, now: number, reason: string): Command {
  requireSafe(isId(reason));
  return Object.freeze({ ...transition(command, "FAILED", now), reason });
}

