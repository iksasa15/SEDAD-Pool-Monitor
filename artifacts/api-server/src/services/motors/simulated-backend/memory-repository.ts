import { SimulationError } from "../simulation/model";
import { scopeKey, type DeviceState, type DeviceTransaction, type MotorRepository, type Target } from "./types";

export class RepositoryFailure extends Error {
  constructor(readonly code: "STORAGE_UNAVAILABLE" | "COMMIT_OUTCOME_UNKNOWN") {
    super(code); this.name = "RepositoryFailure";
  }
}
function empty(): DeviceState {
  return { counter: 0, lastTick: 0, controller: null, commands: new Map(),
    events: [], sessions: new Map(), idempotency: new Map(), deviceEvents: new Map() };
}
type Job = { priority: "STOP" | "NORMAL"; run: () => Promise<void> };
type Queue = { busy: boolean; waiting: Job[] };

/** Test-owned, single-process transactional storage. No external imports or I/O.
 * Deep-copy before work AND commit: escaped transaction handles cannot mutate
 * the committed store. Failures discard the entire draft and release the lock. */
export class InMemoryMotorRepository implements MotorRepository {
  private readonly devices = new Map<string, DeviceState>();
  private readonly queues = new Map<string, Queue>();
  private readonly fenced = new Set<string>();
  private readonly faults = new Map<string, "ROLLBACK" | "LOST_RESPONSE">();

  /** Explicit deterministic fixture hook. Never exposed through an API. */
  failNextCommit(target: Target, mode: "ROLLBACK" | "LOST_RESPONSE" = "ROLLBACK"): void {
    this.faults.set(scopeKey(target), mode);
  }
  /** Detached test inspection only; mutations of this copy cannot affect state. */
  inspect(target: Target): DeviceState {
    return structuredClone(this.devices.get(scopeKey(target)) ?? empty());
  }
  isStorageFenced(target: Target): boolean { return this.fenced.has(scopeKey(target)); }

  withDevice<T>(target: Target, priority: "STOP" | "NORMAL",
    work: (transaction: DeviceTransaction) => Promise<T>): Promise<T> {
    const key = scopeKey(target);
    let queue = this.queues.get(key);
    if (!queue) { queue = { busy: false, waiting: [] }; this.queues.set(key, queue); }
    const owned = queue;
    return new Promise<T>((resolve, reject) => {
      owned.waiting.push({ priority, run: async () => {
        let skip = false, recover = false;
        try {
          const state = structuredClone(this.devices.get(key) ?? empty());
          const result = await work({
            state, storageFenced: this.fenced.has(key),
            skipCommit: () => { skip = true; }, recovered: () => { recover = true; },
            fence: () => { this.fenced.add(key); },
          });
          if (!skip) {
            const mode = this.faults.get(key);
            this.faults.delete(key);
            if (mode === "ROLLBACK") throw new RepositoryFailure("STORAGE_UNAVAILABLE");
            this.devices.set(key, structuredClone(state));
            if (recover) this.fenced.delete(key);
            if (mode === "LOST_RESPONSE") throw new RepositoryFailure("COMMIT_OUTCOME_UNKNOWN");
          }
          resolve(result);
        } catch (error) {
          // Expected validation/auth conflicts rollback without cancelling an
          // unrelated winning command. Unexpected storage failures latch safety.
          if (!(error instanceof SimulationError) || [
            "JOURNAL_ORDER_INVALID", "JOURNAL_REPLAY_INVALID", "COMMAND_STORE_INCONSISTENT",
            "CONTROLLER_UNAVAILABLE", "CLOCK_UNAVAILABLE",
          ].includes(error.code)) this.fenced.add(key);
          reject(error instanceof SimulationError || error instanceof RepositoryFailure
            ? error : new RepositoryFailure("STORAGE_UNAVAILABLE"));
        }
      } });
      if (!owned.busy) {
        owned.busy = true;
        // A same-turn STOP can overtake waiting ordinary work.
        queueMicrotask(() => { void this.drain(key, owned); });
      }
    });
  }
  private async drain(key: string, queue: Queue): Promise<void> {
    while (queue.waiting.length) {
      const stop = queue.waiting.findIndex(job => job.priority === "STOP");
      const [next] = queue.waiting.splice(stop < 0 ? 0 : stop, 1);
      await next.run();
    }
    queue.busy = false;
    this.queues.delete(key);
  }
}
