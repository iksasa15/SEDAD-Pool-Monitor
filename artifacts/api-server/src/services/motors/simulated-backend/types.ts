import type { Command, Evidence, Owner, Status } from "../simulation/model";
import type { GrantFrame, InputFrame } from "../simulation/protocol";
import type { SimulationLimits } from "../simulation/arbiter";

/** These are orchestration ports for simulation, NOT an HTTP authentication API. */
export type Scope = Readonly<{ environment: string; poolScope: string }>;
export type Target = Scope & Readonly<{ safetyNetDeviceId: string }>;
export type VerifiedActor = Scope & Readonly<{ kind: "USER" | "DEVICE"; id: string }>;
export type Permission =
  | Readonly<{ operation: "CREATE"; action: "RAISE" | "LOWER" | "STOP" }>
  | Readonly<{ operation: "READ" | "SESSION" | "DEVICE_EVENT" | "CONTROL" }>;
export interface Authorization {
  /** Resolve opaque trusted-caller context and check CURRENT access on every
   * call. Null denies. Stored actor snapshots are not verified contexts. */
  verify(context: unknown, target: Target, permission: Permission): Promise<VerifiedActor | null>;
}
export type Association = Target & Readonly<{ piDeviceId: string }>;
export type CreateIntent = Readonly<{
  action: "RAISE" | "LOWER" | "STOP";
  idempotencyKey: string;
  expectedSessionId: string | null;
  expectedBootId: string | null;
  expectedGeneration: string | null;
}>;
export type StoredCommand = Readonly<{
  target: Target;
  piDeviceId: string;
  actor: VerifiedActor; // Historical snapshot, never an authorization grant.
  sessionId: string;
  bootId: string;
  generation: string;
  version: number;
  state: Command;
}>;
export type CommandEvent = Readonly<{
  id: string;
  commandId: string;
  kind: "CREATED" | "STATE_CHANGED" | "DEVICE_EVENT";
  atTick: number;
  from: Status | null;
  to: Status;
  reason: string | null;
  deviceEventId: string | null;
}>;
export type ControlSession = Readonly<{
  id: string;
  piDeviceId: string;
  bootId: string;
  generation: string;
  active: boolean;
  grant: GrantFrame;
  uartSequence: string;
  eventSequence: string;
}>;
export type CreationReceipt = Readonly<{ simulationOnly: true; command: StoredCommand }>;
export type IdempotencyRecord = Readonly<{
  fingerprint: string;
  receipt: CreationReceipt;
}>;
export type DeviceReceipt = Readonly<{ simulationOnly: true; command: StoredCommand }>;
export type DeviceEventRecord = Readonly<{ fingerprint: string; receipt: DeviceReceipt }>;
export type Operation =
  | Readonly<{ kind: "receive"; frame: InputFrame }>
  | Readonly<{ kind: "admit" | "start"; commandId: string }>
  | Readonly<{ kind: "complete"; commandId: string; evidence: Evidence }>
  | Readonly<{ kind: "tick" | "bleConnect" | "bleDisconnect" | "communicationLost" }>
  | Readonly<{ kind: "reboot"; bootId: string }>;
export type JournalStep = Readonly<{ atTick: number; operation: Operation; error: string | null }>;
export type ControllerJournal = {
  initialBootId: string;
  initialTick: number;
  limits: SimulationLimits;
  steps: JournalStep[];
};
export type DeviceState = {
  counter: number;
  lastTick: number;
  controller: ControllerJournal | null;
  commands: Map<string, StoredCommand>;
  events: CommandEvent[];
  sessions: Map<string, ControlSession>;
  idempotency: Map<string, IdempotencyRecord>;
  deviceEvents: Map<string, DeviceEventRecord>;
};
export type ControlView = Readonly<{
  simulationOnly: true;
  owner: Owner;
  bootId: string | null;
  generation: string | null;
  sessionId: string | null;
  simulatedUartOutputs: "DISABLED" | "RAISE" | "LOWER";
  physicalPosition: "UNKNOWN";
  physicallyStationary: null;
  storageFenced: boolean;
}>;
export interface DeviceTransaction {
  readonly state: DeviceState;
  readonly storageFenced: boolean;
  /** Exact read-only replay: no commit, counter increment or write fault hook. */
  skipCommit(): void;
  fence(): void;
  /** Only fresh successful acquisition may clear an uncertain-storage latch. */
  recovered(): void;
}
export interface MotorRepository {
  /** Serial, atomic, isolated drafts per environment/pool/net. Implementations
   * must rollback rejected work, retain immutable receipts and fence uncertain
   * storage failures. STOP has priority over waiting ordinary operations. */
  withDevice<T>(target: Target, priority: "STOP" | "NORMAL",
    work: (transaction: DeviceTransaction) => Promise<T>): Promise<T>;
}
export function scopeKey(target: Target): string {
  return JSON.stringify([target.environment, target.poolScope, target.safetyNetDeviceId]);
}
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value !== null && typeof value === "object") return "{" +
    Object.keys(value).sort().map(key => JSON.stringify(key) + ":" +
      canonical((value as Record<string, unknown>)[key])).join(",") + "}";
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error("INVALID_CANONICAL_VALUE");
  return encoded;
}
/** Service results have no Maps and are detached from repository-owned objects. */
export function immutable<T>(value: T): T {
  const clone = structuredClone(value);
  function freeze(item: unknown): void {
    if (item !== null && typeof item === "object") {
      for (const child of Object.values(item)) freeze(child);
      Object.freeze(item);
    }
  }
  freeze(clone);
  return clone;
}
