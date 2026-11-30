import { MotorSimulation } from "../simulation/arbiter";
import { requireSafe, SimulationError } from "../simulation/model";
import type { DeviceState, JournalStep, Operation } from "./types";

function invoke(sim: MotorSimulation, operation: Operation): unknown {
  switch (operation.kind) {
    case "receive": return sim.receive(operation.frame);
    case "admit": return sim.admit(operation.commandId);
    case "start": return sim.start(operation.commandId);
    case "complete": return sim.complete(operation.commandId, operation.evidence);
    case "tick": return sim.tick();
    case "bleConnect": return sim.bleConnect();
    case "bleDisconnect": return sim.bleDisconnect();
    case "communicationLost": return sim.communicationLost();
    case "reboot": return sim.reboot(operation.bootId);
  }
}
function errorCode(error: unknown): string {
  if (error instanceof SimulationError) return error.code;
  throw new SimulationError("CONTROLLER_UNAVAILABLE");
}
/** Clone Stage 1 by replaying an exclusively in-memory deterministic journal.
 * This never re-delivers any frame to a transport. No private Stage 1 members
 * are copied or changed. Production durability requires a separately reviewed
 * adapter; this class is not an actuator abstraction. */
export class ControllerDraft {
  readonly sim: MotorSimulation;
  private at: number;
  constructor(private readonly state: DeviceState, now: number, storageFenced: boolean) {
    const journal = state.controller;
    requireSafe(journal, "CONTROL_NOT_READY");
    this.at = journal.initialTick;
    this.sim = new MotorSimulation(() => this.at, journal.initialBootId, journal.limits);
    for (const step of journal.steps) {
      requireSafe(step.atTick >= this.at, "JOURNAL_ORDER_INVALID");
      this.at = step.atTick;
      let error: string | null = null;
      try { invoke(this.sim, step.operation); } catch (caught) { error = errorCode(caught); }
      requireSafe(error === step.error, "JOURNAL_REPLAY_INVALID");
    }
    requireSafe(now >= this.at, "CLOCK_UNAVAILABLE");
    this.at = now;
    this.perform({ kind: "tick" });
    if (storageFenced && this.sim.snapshot().owner === "UART")
      this.perform({ kind: "communicationLost" });
  }
  perform(operation: Operation): { value: unknown; error: string | null } {
    let value: unknown, error: string | null = null;
    try { value = invoke(this.sim, operation); } catch (caught) { error = errorCode(caught); }
    const step: JournalStep = { atTick: this.at, operation: structuredClone(operation), error };
    this.state.controller!.steps.push(step);
    return { value, error };
  }
}
