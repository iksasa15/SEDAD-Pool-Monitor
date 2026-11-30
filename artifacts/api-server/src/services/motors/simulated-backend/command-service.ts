import { MotorSimulation, type SimulationLimits } from "../simulation/arbiter";
import {
  exactObject, isAction, isCounter, isId, isTick, requireSafe, SimulationError, terminal,
} from "../simulation/model";
import { validateFrame, type CommandFrame, type GrantFrame } from "../simulation/protocol";
import { ControllerDraft } from "./controller";
import {
  canonical, immutable, type Association, type Authorization, type ControlSession,
  type ControlView, type CreateIntent, type CreationReceipt, type DeviceTransaction,
  type MotorRepository, type Permission, type Scope, type StoredCommand, type Target, type VerifiedActor,
} from "./types";

class CommittedRejection {
  constructor(readonly code: string) {}
}
type Context = {
  tx: DeviceTransaction; actor: VerifiedActor; association: Association; target: Target; now: number;
};
type Configuration = Readonly<{
  scope: Scope;
  associations: readonly Association[];
  limits: SimulationLimits;
  commandTtlMs: number;
  clock: () => number;
  repository: MotorRepository;
  authorization?: Authorization; // Absent denies; never assumes trusted access.
}>;
function intent(value: unknown): CreateIntent {
  exactObject(value, ["action", "idempotencyKey", "expectedSessionId", "expectedBootId", "expectedGeneration"]);
  requireSafe(isAction(value.action) && isId(value.idempotencyKey), "INVALID_INTENT");
  if (value.action === "STOP") requireSafe(value.expectedSessionId === null &&
    value.expectedBootId === null && value.expectedGeneration === null, "INVALID_STOP_CONTEXT");
  else requireSafe(isId(value.expectedSessionId) && isId(value.expectedBootId) &&
    isCounter(value.expectedGeneration), "INVALID_CONTROL_CONTEXT");
  return immutable(value) as CreateIntent;
}

/** Standalone test-owned orchestration. No application registration or I/O.
 * Authorization is injected and rechecked INSIDE the repository lock. */
export class SimulatedMotorCommandService {
  private readonly scope: Scope;
  private readonly associations: readonly Association[];
  private readonly limits: SimulationLimits;
  private readonly ttl: number;
  private readonly authorization: Authorization;
  private readonly repository: MotorRepository;
  private readonly clock: () => number;
  constructor(configuration: Configuration) {
    exactObject(configuration.scope, ["environment", "poolScope"]);
    requireSafe(isId(configuration.scope.environment) && isId(configuration.scope.poolScope), "INVALID_SCOPE");
    requireSafe(typeof configuration.clock === "function" &&
      typeof configuration.repository?.withDevice === "function", "INVALID_CONFIGURATION");
    // Reuse Stage 1 validation rather than invent a second limits validator.
    new MotorSimulation(() => 0, "configuration-check", configuration.limits);
    requireSafe(isTick(configuration.commandTtlMs) && configuration.commandTtlMs > 0 &&
      configuration.commandTtlMs <= configuration.limits.grantMs, "INVALID_CONFIGURATION");
    requireSafe(Array.isArray(configuration.associations), "INVALID_ASSOCIATIONS");
    for (const row of configuration.associations) {
      exactObject(row, ["environment", "poolScope", "safetyNetDeviceId", "piDeviceId"]);
      requireSafe(Object.values(row).every(isId) && row.piDeviceId !== row.safetyNetDeviceId, "INVALID_ASSOCIATIONS");
    }
    this.scope = immutable(configuration.scope);
    this.associations = immutable(configuration.associations);
    this.limits = immutable(configuration.limits);
    this.ttl = configuration.commandTtlMs;
    const authorization = configuration.authorization ?? { verify: async () => null };
    requireSafe(typeof authorization.verify === "function", "INVALID_AUTHORIZATION");
    this.authorization = { verify: authorization.verify.bind(authorization) };
    this.repository = configuration.repository;
    this.clock = configuration.clock;
  }
  private association(target: Target): Association {
    const scoped = this.associations.filter(row =>
      row.environment === target.environment && row.poolScope === target.poolScope);
    const matches = scoped.filter(row => row.safetyNetDeviceId === target.safetyNetDeviceId);
    requireSafe(matches.length > 0, "ASSOCIATION_MISSING");
    requireSafe(matches.length === 1 &&
      scoped.filter(row => row.piDeviceId === matches[0].piDeviceId).length === 1,
    "ASSOCIATION_AMBIGUOUS");
    return matches[0];
  }
  private async run<T>(context: unknown, deviceId: string, permission: Permission,
    work: (context: Context) => T | CommittedRejection): Promise<T> {
    requireSafe(isId(deviceId), "INVALID_DEVICE");
    const target: Target = immutable({ ...this.scope, safetyNetDeviceId: deviceId });
    const result = await this.repository.withDevice<T | CommittedRejection>(target,
      permission.operation === "CREATE" && permission.action === "STOP" ? "STOP" : "NORMAL",
      async tx => {
        let verified: VerifiedActor | null;
        try { verified = await this.authorization.verify(context, target, immutable(permission)); }
        catch { throw new SimulationError("AUTH_UNAVAILABLE"); }
        requireSafe(verified, "ACCESS_DENIED");
        exactObject(verified, ["kind", "id", "environment", "poolScope"]);
        requireSafe(isId(verified.id) && verified.environment === target.environment &&
          verified.poolScope === target.poolScope, "ACCESS_DENIED");
        const deviceOperation = ["SESSION", "DEVICE_EVENT", "CONTROL"].includes(permission.operation);
        requireSafe(verified.kind === (deviceOperation ? "DEVICE" : "USER"), "ACCESS_DENIED");
        const actor = immutable(verified), association = this.association(target);
        if (deviceOperation) requireSafe(actor.id === association.piDeviceId, "DEVICE_ACCESS_DENIED");
        // Historical receipt replay needs current authorization, not a healthy
        // execution clock or current session. Sample time lazily AFTER replay.
        let sampled: number | undefined;
        const clock = this.clock, maxSession = this.limits.sessionMs;
        return work({ tx, actor, association, target, get now() {
          if (sampled !== undefined) return sampled;
          let value: unknown;
          try { value = clock(); } catch { value = null; }
          if (!isTick(value) || value < tx.state.lastTick || value > Number.MAX_SAFE_INTEGER - maxSession) {
            tx.fence(); throw new SimulationError("CLOCK_UNAVAILABLE");
          }
          tx.state.lastTick = value; sampled = value;
          return value;
        } });
      });
    if (result instanceof CommittedRejection) throw new SimulationError(result.code);
    return immutable(result);
  }
  private next(c: Context, prefix: string): string {
    requireSafe(Number.isSafeInteger(c.tx.state.counter + 1), "CAPACITY_EXHAUSTED");
    return `${prefix}-${++c.tx.state.counter}`;
  }
  private synchronize(c: Context, draft: ControllerDraft): void {
    const snapshot = draft.sim.snapshot(), state = c.tx.state;
    for (const command of snapshot.commands) {
      const stored = state.commands.get(command.id);
      requireSafe(stored, "COMMAND_STORE_INCONSISTENT");
      if (canonical(stored.state) !== canonical(command)) {
        const updated = immutable({ ...stored, state: command, version: stored.version + 1 });
        state.commands.set(command.id, updated);
        state.events.push(immutable({
          id: this.next(c, "history"), commandId: command.id, kind: "STATE_CHANGED",
          atTick: c.now, from: stored.state.status, to: command.status, reason: command.reason, deviceEventId: null,
        }));
      }
    }
    for (const [id, session] of state.sessions) state.sessions.set(id,
      immutable({ ...session, active: snapshot.owner === "UART" && snapshot.sessionId === id }));
  }
  private prepare(c: Context): ControllerDraft {
    const draft = new ControllerDraft(c.tx.state, c.now, c.tx.storageFenced);
    this.synchronize(c, draft);
    return draft;
  }
  private view(c: Context, draft: ControllerDraft | null): ControlView {
    const snapshot = draft?.sim.snapshot();
    return immutable({
      simulationOnly: true, owner: snapshot?.owner ?? "NONE", bootId: snapshot?.bootId ?? null,
      generation: snapshot?.generation ?? null, sessionId: snapshot?.sessionId ?? null,
      simulatedUartOutputs: snapshot?.simulatedUartOutputs ?? "DISABLED",
      physicalPosition: "UNKNOWN", physicallyStationary: null, storageFenced: c.tx.storageFenced,
    });
  }
  private current(c: Context, draft: ControllerDraft): ControlSession {
    const snapshot = draft.sim.snapshot();
    requireSafe(snapshot.owner !== "BLE", "BLE_OWNS_CONTROL");
    const session = snapshot.sessionId ? c.tx.state.sessions.get(snapshot.sessionId) : null;
    requireSafe(snapshot.owner === "UART" && session?.active, "CONTROL_NOT_READY");
    return session;
  }
  private match(session: ControlSession, bootId: string, generation: string, sessionId: string): void {
    requireSafe(session.bootId === bootId && session.generation === generation &&
      session.id === sessionId, "STALE_CONTROL_CONTEXT");
  }
  private advanceSequence(session: ControlSession): string {
    const sequence = (BigInt(session.uartSequence) + 1n).toString();
    requireSafe(isCounter(sequence), "SEQUENCE_EXHAUSTED");
    return sequence;
  }

  openSession(context: unknown, deviceId: string, input: unknown): Promise<ControlSession> {
    exactObject(input, ["bootId", "sessionId"]);
    requireSafe(isId(input.bootId) && isId(input.sessionId), "INVALID_SESSION");
    const request = immutable(input) as { bootId: string; sessionId: string };
    return this.run(context, deviceId, { operation: "SESSION" }, c => {
      if (!c.tx.state.controller) c.tx.state.controller = {
        initialBootId: request.bootId, initialTick: c.now, limits: this.limits, steps: [],
      };
      const draft = this.prepare(c), hello = draft.sim.hello();
      requireSafe(hello.bootId === request.bootId, "STALE_CONTROL_CONTEXT");
      const outcome = draft.perform({ kind: "receive", frame: {
        type: "control", v: 1, kind: "acquire", bootId: hello.bootId,
        generation: hello.generation, sessionId: request.sessionId,
      } });
      this.synchronize(c, draft);
      if (outcome.error) return new CommittedRejection(outcome.error);
      const grant = outcome.value as GrantFrame;
      const session: ControlSession = immutable({
        id: grant.sessionId, piDeviceId: c.association.piDeviceId,
        bootId: grant.bootId, generation: grant.generation, active: true,
        grant, uartSequence: "0", eventSequence: "0",
      });
      c.tx.state.sessions.set(session.id, session);
      c.tx.recovered();
      return session;
    });
  }

  create(context: unknown, deviceId: string, input: unknown):
    Promise<{ receipt: CreationReceipt; replayed: boolean }> {
    const request = intent(input);
    return this.run(context, deviceId, { operation: "CREATE", action: request.action }, c => {
      const key = canonical([c.actor.kind, c.actor.id, request.idempotencyKey]);
      const fingerprint = canonical({ actor: c.actor, target: c.target, association: c.association, request });
      const saved = c.tx.state.idempotency.get(key);
      if (saved) {
        requireSafe(saved.fingerprint === fingerprint, "IDEMPOTENCY_CONFLICT");
        c.tx.skipCommit();
        return { receipt: saved.receipt, replayed: true };
      }
      requireSafe(!c.tx.storageFenced, "CONTROL_REACQUISITION_REQUIRED");
      const draft = this.prepare(c), session = this.current(c, draft);
      if (request.action !== "STOP") {
        this.match(session, request.expectedBootId!, request.expectedGeneration!, request.expectedSessionId!);
        requireSafe(![...c.tx.state.commands.values()].some(row => !terminal(row.state)), "MOVEMENT_BUSY");
      }
      const sequence = this.advanceSequence(session);
      const frame: CommandFrame = {
        type: "control", v: 1, kind: "command",
        bootId: session.bootId, generation: session.generation, sessionId: session.id,
        commandId: this.next(c, "command"), deliveryId: this.next(c, "delivery"),
        sequence, action: request.action, grantId: request.action === "STOP" ? null : session.grant.grantId,
        expiresAtTick: request.action === "STOP" ? c.now + this.ttl :
          Math.min(c.now + this.ttl, session.grant.expiresAtTick),
      };
      const outcome = draft.perform({ kind: "receive", frame });
      if (outcome.error) {
        this.synchronize(c, draft);
        return new CommittedRejection(outcome.error);
      }
      const state = outcome.value as StoredCommand["state"];
      const command: StoredCommand = immutable({
        target: c.target, piDeviceId: c.association.piDeviceId, actor: c.actor,
        sessionId: session.id, bootId: session.bootId, generation: session.generation, version: 1, state,
      });
      c.tx.state.commands.set(state.id, command);
      c.tx.state.sessions.set(session.id, immutable({ ...session, uartSequence: sequence }));
      c.tx.state.events.push(immutable({
        id: this.next(c, "history"), commandId: state.id, kind: "CREATED",
        atTick: c.now, from: null, to: state.status, reason: state.reason, deviceEventId: null,
      }));
      this.synchronize(c, draft);
      const receipt: CreationReceipt = immutable({ simulationOnly: true, command });
      c.tx.state.idempotency.set(key, immutable({ fingerprint, receipt }));
      return { receipt, replayed: false };
    });
  }

  reportEvent(context: unknown, deviceId: string, input: unknown):
    Promise<{ receipt: CreationReceipt; replayed: boolean }> {
    const frame = validateFrame(input);
    requireSafe(frame.kind === "event", "INVALID_EVENT");
    return this.run(context, deviceId, { operation: "DEVICE_EVENT" }, c => {
      const fingerprint = canonical({ actor: c.actor, association: c.association, frame });
      const prior = c.tx.state.deviceEvents.get(frame.eventId);
      if (prior) {
        requireSafe(prior.fingerprint === fingerprint, "DEVICE_EVENT_CONFLICT");
        c.tx.skipCommit();
        return { receipt: prior.receipt, replayed: true };
      }
      requireSafe(!c.tx.storageFenced, "CONTROL_REACQUISITION_REQUIRED");
      const draft = this.prepare(c), session = this.current(c, draft);
      this.match(session, frame.bootId, frame.generation, frame.sessionId);
      requireSafe(BigInt(frame.sequence) > BigInt(session.eventSequence), "STALE_DEVICE_EVENT");
      const stored = c.tx.state.commands.get(frame.commandId);
      requireSafe(stored && stored.piDeviceId === c.actor.id &&
        stored.state.deliveryId === frame.deliveryId && stored.sessionId === session.id &&
        stored.bootId === session.bootId && stored.generation === session.generation, "COMMAND_NOT_FOUND");
      const operation = frame.event === "ACCEPTED" ? { kind: "admit" as const, commandId: frame.commandId } :
        frame.event === "EXECUTING" ? { kind: "start" as const, commandId: frame.commandId } :
        frame.event === "OUTPUTS_DISABLED" ? { kind: "complete" as const, commandId: frame.commandId,
          evidence: { kind: "OUTPUTS_DISABLED" as const } } : { kind: "communicationLost" as const };
      const outcome = draft.perform(operation);
      this.synchronize(c, draft);
      if (outcome.error) return new CommittedRejection(outcome.error);
      const after = c.tx.state.commands.get(frame.commandId)!;
      c.tx.state.sessions.set(session.id, immutable({
        ...c.tx.state.sessions.get(session.id)!, eventSequence: frame.sequence,
      }));
      c.tx.state.events.push(immutable({
        id: this.next(c, "history"), commandId: frame.commandId, kind: "DEVICE_EVENT",
        atTick: c.now, from: stored.state.status, to: after.state.status,
        reason: after.state.reason, deviceEventId: frame.eventId,
      }));
      const receipt = immutable({ simulationOnly: true as const, command: after });
      c.tx.state.deviceEvents.set(frame.eventId, immutable({ fingerprint, receipt }));
      return { receipt, replayed: false };
    });
  }

  heartbeat(context: unknown, deviceId: string, input: unknown): Promise<ControlSession> {
    const frame = validateFrame(input);
    requireSafe(frame.kind === "heartbeat", "INVALID_HEARTBEAT");
    return this.run(context, deviceId, { operation: "CONTROL" }, c => {
      requireSafe(!c.tx.storageFenced, "CONTROL_REACQUISITION_REQUIRED");
      const draft = this.prepare(c), session = this.current(c, draft);
      this.match(session, frame.bootId, frame.generation, frame.sessionId);
      const outcome = draft.perform({ kind: "receive", frame });
      this.synchronize(c, draft);
      if (outcome.error) return new CommittedRejection(outcome.error);
      const updated = immutable({ ...session, grant: outcome.value as GrantFrame, uartSequence: frame.sequence });
      c.tx.state.sessions.set(session.id, updated);
      return updated;
    });
  }

  signal(context: unknown, deviceId: string, input: unknown): Promise<ControlView> {
    requireSafe(input !== null && typeof input === "object", "INVALID_SIGNAL");
    const kind = Object.getOwnPropertyDescriptor(input, "kind")?.value;
    requireSafe(["bleConnect", "bleDisconnect", "communicationLost", "reboot"].includes(kind), "INVALID_SIGNAL");
    exactObject(input, kind === "reboot" ? ["kind", "bootId"] : ["kind"]);
    if (kind === "reboot") requireSafe(isId(input.bootId), "INVALID_BOOT_ID");
    const operation = immutable(input) as { kind: "bleConnect" | "bleDisconnect" | "communicationLost" } |
      { kind: "reboot"; bootId: string };
    return this.run(context, deviceId, { operation: "CONTROL" }, c => {
      const draft = this.prepare(c), outcome = draft.perform(operation);
      this.synchronize(c, draft);
      if (outcome.error) return new CommittedRejection(outcome.error);
      return this.view(c, draft);
    });
  }

  list(context: unknown, deviceId: string) {
    return this.run(context, deviceId, { operation: "READ" }, c => {
      const draft = c.tx.state.controller ? this.prepare(c) : null;
      return { commands: [...c.tx.state.commands.values()], control: this.view(c, draft) };
    });
  }
  get(context: unknown, deviceId: string, commandId: string) {
    requireSafe(isId(commandId), "INVALID_COMMAND_ID");
    return this.run(context, deviceId, { operation: "READ" }, c => {
      const draft = c.tx.state.controller ? this.prepare(c) : null;
      const command = c.tx.state.commands.get(commandId);
      requireSafe(command, "COMMAND_NOT_FOUND");
      return { command, control: this.view(c, draft) };
    });
  }
  history(context: unknown, deviceId: string, commandId: string) {
    requireSafe(isId(commandId), "INVALID_COMMAND_ID");
    return this.run(context, deviceId, { operation: "READ" }, c => {
      const draft = c.tx.state.controller ? this.prepare(c) : null;
      requireSafe(c.tx.state.commands.has(commandId), "COMMAND_NOT_FOUND");
      return { events: c.tx.state.events.filter(row => row.commandId === commandId), control: this.view(c, draft) };
    });
  }
}
