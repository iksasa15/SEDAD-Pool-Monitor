import {
  createCommand, exactObject, fail, isId, isTick, requireSafe, SimulationError,
  terminal, transition, validateEvidence, type Command, type Evidence, type Owner,
} from "./model";
import { FrameDecoder, validateFrame, type CommandFrame, type GrantFrame, type HelloFrame } from "./protocol";

export type SimulationLimits = Readonly<{
  sessionMs: number;
  heartbeatMs: number;
  grantMs: number;
  maxRecords: number;
}>;
type Session = {
  id: string; deadline: number; heartbeat: number; challengeId: string;
  grantId: string; grantDeadline: number; grantUsed: boolean; sequence: bigint;
};
/** Executable MODEL ONLY. Outputs below are in-memory intent, never GPIO.
 * No timers: the simulation driver must call tick() or another operation.
 * Timing values are mandatory test inputs, not approved hardware defaults. */
export class MotorSimulation {
  private owner: Owner = "NONE";
  private bootId: string;
  private generation = 0n;
  private session: Session | null = null;
  private outputs: "DISABLED" | "RAISE" | "LOWER" = "DISABLED";
  private lastTick = 0;
  private serial = 0;
  private readonly limits: SimulationLimits;
  private readonly commands = new Map<string, Command>();
  private readonly frames = new Map<string, CommandFrame>();
  private readonly deliveries = new Set<string>();
  private readonly retiredSessions = new Set<string>();
  private readonly boots = new Set<string>();
  private readonly decoder = new FrameDecoder();

  constructor(private readonly clock: () => number, bootId: string, limits: SimulationLimits) {
    requireSafe(typeof clock === "function" && isId(bootId), "INVALID_CONFIGURATION");
    exactObject(limits, ["sessionMs", "heartbeatMs", "grantMs", "maxRecords"]);
    requireSafe([limits.sessionMs, limits.heartbeatMs, limits.grantMs].every(n => isTick(n) && n > 0) &&
      limits.grantMs <= limits.heartbeatMs && limits.heartbeatMs <= limits.sessionMs &&
      Number.isInteger(limits.maxRecords) && limits.maxRecords > 0 && limits.maxRecords <= 10000,
    "INVALID_CONFIGURATION");
    this.limits = Object.freeze({ ...limits });
    this.bootId = bootId;
    this.boots.add(bootId);
    this.now();
  }
  private now(): number {
    let now: unknown;
    try { now = this.clock(); } catch { now = null; }
    if (!isTick(now) || now < this.lastTick ||
        now > Number.MAX_SAFE_INTEGER - this.limits.sessionMs) {
      this.fence(this.lastTick, "CLOCK_UNAVAILABLE");
      throw new SimulationError("CLOCK_UNAVAILABLE");
    }
    this.lastTick = now;
    return now;
  }
  private nextId(): string {
    requireSafe(Number.isSafeInteger(this.serial + 1), "CAPACITY_EXHAUSTED");
    return `sim-${++this.serial}`;
  }
  private fence(now: number, reason: string): void {
    // Disable FIRST, before bookkeeping. BLE's own outputs are not modelled here.
    this.outputs = "DISABLED";
    this.decoder.reset();
    for (const [id, command] of this.commands) {
      if (!terminal(command)) this.commands.set(id, fail(command, now, reason));
    }
    this.session = null;
    if (this.owner === "UART") this.owner = "NONE";
    this.generation += 1n;
  }
  tick(): void {
    const now = this.now();
    for (const [id, command] of this.commands) {
      if (now >= command.expiresAtTick) {
        if (command.status === "PENDING")
          this.commands.set(id, transition(command, "EXPIRED", now));
        else if (command.status === "ACCEPTED")
          this.commands.set(id, fail(command, now, "START_DEADLINE_EXPIRED"));
      }
    }
    if (this.session && (now >= this.session.deadline || now >= this.session.heartbeat)) {
      this.fence(now, "SESSION_EXPIRED");
    }
  }
  hello(): HelloFrame {
    this.tick();
    return Object.freeze({ type: "control", v: 1, kind: "hello",
      bootId: this.bootId, generation: this.generation.toString() });
  }
  snapshot() {
    this.tick();
    return Object.freeze({
      simulationOnly: true as const, owner: this.owner, bootId: this.bootId,
      generation: this.generation.toString(), sessionId: this.session?.id ?? null,
      simulatedUartOutputs: this.outputs,
      physicalPosition: "UNKNOWN" as const, physicallyStationary: null,
      commands: Object.freeze([...this.commands.values()]),
    });
  }
  private grant(): GrantFrame {
    const session = this.session!;
    return Object.freeze({
      type: "control", v: 1, kind: "grant", bootId: this.bootId,
      generation: this.generation.toString(), sessionId: session.id,
      grantId: session.grantId, challengeId: session.challengeId,
      expiresAtTick: session.grantDeadline, heartbeatUntilTick: session.heartbeat,
      sessionUntilTick: session.deadline,
    });
  }
  private newDelivery(frame: CommandFrame): void {
    requireSafe(!this.commands.has(frame.commandId), "DUPLICATE_COMMAND");
    requireSafe(!this.deliveries.has(frame.deliveryId), "DUPLICATE_DELIVERY");
    requireSafe(BigInt(frame.sequence) > this.session!.sequence, "INVALID_SEQUENCE");
    requireSafe(this.commands.size < this.limits.maxRecords, "CAPACITY_EXHAUSTED");
    this.session!.sequence = BigInt(frame.sequence);
  }
  /** Control-only simulated bytes, NOT a serial driver or telemetry demux.
   * Validate the whole batch before applying frames. A corrupted batch cannot
   * fence then accidentally reacquire using later frames in that same chunk. */
  receiveBytes(chunk: Uint8Array): readonly (GrantFrame | Command | null)[] {
    this.tick();
    try {
      const decoded = this.decoder.push(chunk);
      requireSafe(decoded.errors.length === 0, "CONTROL_STREAM_INVALID");
      return Object.freeze(decoded.frames.map(frame => this.receive(frame)));
    } catch (error) {
      this.communicationLost();
      this.decoder.reset();
      throw error instanceof SimulationError ? error : new SimulationError("CONTROL_STREAM_INVALID");
    }
  }
  /** Only Pi->controller frame directions are actionable. Hello/grant/event are
   * validated by the protocol but can never impersonate controller authority. */
  receive(input: unknown): GrantFrame | Command | null {
    this.tick();
    try {
      const frame = validateFrame(input), now = this.lastTick;
      requireSafe(["acquire", "heartbeat", "command", "release"].includes(frame.kind), "WRONG_DIRECTION");
      requireSafe(this.owner !== "BLE", "BLE_OWNS_CONTROL");
      requireSafe(frame.bootId === this.bootId &&
        frame.generation === this.generation.toString(), "STALE_FENCE");
      if (frame.kind === "acquire") {
        requireSafe(this.owner === "NONE" && !this.session, "CONTROL_BUSY");
        requireSafe(!this.retiredSessions.has(frame.sessionId), "RETIRED_SESSION");
        requireSafe(this.retiredSessions.size < this.limits.maxRecords, "CAPACITY_EXHAUSTED");
        this.retiredSessions.add(frame.sessionId);
        this.session = {
          id: frame.sessionId, deadline: now + this.limits.sessionMs,
          heartbeat: now + this.limits.heartbeatMs, challengeId: this.nextId(),
          grantId: this.nextId(), grantDeadline: now + this.limits.grantMs,
          grantUsed: false, sequence: 0n,
        };
        this.owner = "UART";
        return this.grant();
      }
      requireSafe(this.owner === "UART" && this.session &&
        "sessionId" in frame && frame.sessionId === this.session.id, "INVALID_SESSION");
      if (frame.kind === "release") { this.fence(now, "SESSION_RELEASED"); return null; }
      if (frame.kind === "heartbeat") {
        requireSafe(frame.challengeId === this.session.challengeId, "INVALID_CHALLENGE");
        requireSafe(BigInt(frame.sequence) > this.session.sequence, "INVALID_SEQUENCE");
        this.session.sequence = BigInt(frame.sequence);
        this.session.heartbeat = Math.min(now + this.limits.heartbeatMs, this.session.deadline);
        this.session.challengeId = this.nextId(); // Old challenges cannot renew.
        return this.grant(); // Does NOT renew/replace the movement grant.
      }
      requireSafe(frame.kind === "command", "WRONG_DIRECTION");
      if (frame.action === "STOP") {
        // Even a rejected duplicate/full-history STOP cannot leave UART driving.
        try {
          this.newDelivery(frame);
          requireSafe(now < frame.expiresAtTick, "COMMAND_EXPIRED");
        } finally { this.fence(now, "STOP_PREEMPTED"); }
        const pending = createCommand(frame.commandId, frame.deliveryId, "STOP", now, frame.expiresAtTick);
        const stopped = transition(transition(pending, "ACCEPTED", now),
          "CONFIRMED", now, { kind: "OUTPUTS_DISABLED" });
        this.commands.set(stopped.id, stopped);
        this.deliveries.add(stopped.deliveryId);
        return stopped;
      }
      this.newDelivery(frame);
      requireSafe(![...this.commands.values()].some(command => !terminal(command)), "MOVEMENT_BUSY");
      requireSafe(!this.session.grantUsed && frame.grantId === this.session.grantId, "INVALID_GRANT");
      requireSafe(now < this.session.grantDeadline && now < frame.expiresAtTick &&
        frame.expiresAtTick <= this.session.grantDeadline, "COMMAND_EXPIRED");
      const command = createCommand(frame.commandId, frame.deliveryId, frame.action, now, frame.expiresAtTick);
      this.commands.set(command.id, command);
      this.frames.set(command.id, frame);
      this.deliveries.add(command.deliveryId);
      return command;
    } catch (error) {
      // Invalid/uncertain control input must not leave UART motion permitted.
      if (this.owner === "UART") this.fence(this.lastTick, "INVALID_CONTROL_INPUT");
      throw error instanceof SimulationError ? error : new SimulationError("INVALID_CONTROL_INPUT");
    }
  }
  admit(commandId: string): Command {
    this.tick();
    const command = this.active(commandId);
    requireSafe(command.status === "PENDING", "COMMAND_NOT_PENDING");
    const frame = this.frames.get(command.id)!;
    requireSafe(this.session && !this.session.grantUsed &&
      frame.grantId === this.session.grantId, "INVALID_GRANT");
    this.session.grantUsed = true;
    const admitted = transition(command, "ACCEPTED", this.lastTick);
    this.commands.set(command.id, admitted);
    return admitted;
  }
  start(commandId: string): Command {
    this.tick();
    const command = this.active(commandId);
    const running = transition(command, "EXECUTING", this.lastTick);
    this.commands.set(command.id, running);
    this.outputs = command.action === "RAISE" ? "RAISE" : "LOWER";
    return running;
  }
  private active(commandId: string): Command {
    requireSafe(isId(commandId), "INVALID_IDENTIFIER");
    const command = this.commands.get(commandId), frame = this.frames.get(commandId);
    requireSafe(command && !terminal(command) && frame, "NO_ACTIVE_COMMAND");
    requireSafe(this.owner === "UART" && this.session && frame.bootId === this.bootId &&
      frame.generation === this.generation.toString() && frame.sessionId === this.session.id, "INVALID_SESSION");
    return command;
  }
  complete(commandId: string, evidence: Evidence): Command {
    this.tick();
    const command = this.active(commandId);
    requireSafe(command.status === "EXECUTING", "INVALID_TRANSITION");
    this.outputs = "DISABLED";
    let completed: Command;
    try {
      validateEvidence(evidence);
      completed = transition(command, "CONFIRMED", this.lastTick, evidence);
    } catch (error) {
      if (!(error instanceof SimulationError)) throw error;
      completed = fail(command, this.lastTick, "POSITION_UNVERIFIED");
    }
    this.commands.set(commandId, completed);
    // One movement grant/session only; completion never resumes other commands.
    this.fence(this.lastTick, "MOVEMENT_ENDED");
    return completed;
  }
  bleConnect(): void {
    // Local takeover disables UART even if the injected clock is unavailable.
    try { this.tick(); } finally {
      this.fence(this.lastTick, "BLE_PREEMPTED");
      this.owner = "BLE";
    }
  }
  bleDisconnect(): void {
    this.tick();
    requireSafe(this.owner === "BLE", "BLE_NOT_CONNECTED");
    this.fence(this.lastTick, "BLE_DISCONNECTED");
    this.owner = "NONE"; // Never restore a saved UART session.
  }
  communicationLost(): void {
    this.tick();
    if (this.owner !== "BLE") this.fence(this.lastTick, "COMMUNICATION_LOST");
  }
  reboot(newBootId: string): void {
    this.tick();
    requireSafe(isId(newBootId) && !this.boots.has(newBootId), "INVALID_BOOT_ID");
    requireSafe(this.boots.size < this.limits.maxRecords, "CAPACITY_EXHAUSTED");
    this.fence(this.lastTick, "ESP_REBOOTED");
    this.boots.add(newBootId); this.bootId = newBootId; this.owner = "NONE";
  }
}
