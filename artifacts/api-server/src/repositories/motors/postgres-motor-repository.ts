import { createHash, randomBytes } from "node:crypto";
import { exactObject, isId, requireSafe, SimulationError } from "../../services/motors/simulation/model";
import { canonical, scopeKey, type DeviceState, type DeviceTransaction, type MotorRepository, type Target } from "../../services/motors/simulated-backend/types";
import { RepositoryFailure } from "../../services/motors/simulated-backend/memory-repository";
import { emptyState, safeBigint, validateState, unchangedRecords } from "./motor-row-mappers";
import { validateOptions, type MotorPostgresOptions, type MotorSqlClient, type MotorSqlPool } from "./motor-postgres-options";

const EXECUTOR_LOCK = "4270041796070917";
type Job = { priority: "STOP" | "NORMAL"; run: () => Promise<void> };
type Queue = { busy: boolean; jobs: Job[] };
const corruptCodes = new Set(["CORRUPT_MOTOR_STORAGE", "JOURNAL_ORDER_INVALID",
  "JOURNAL_REPLAY_INVALID", "COMMAND_STORE_INCONSISTENT", "CLOCK_UNAVAILABLE", "INVALID_INPUT"]);

/** Unregistered, socket-only disposable simulation adapter. Exactly one executor
 * holds a session advisory lease for this entire test database. No auto retries. */
export class PostgresMotorRepository implements MotorRepository {
  private readonly options: MotorPostgresOptions;
  private lease: MotorSqlClient | null = null;
  private incarnation: string | null = null;
  private dead = false;
  private starting = false;
  private startupDone: Promise<void> = Promise.resolve();
  private closing: Promise<void> | undefined;
  private readonly transactions = new Set<{ abort: () => void; done: Promise<void> }>();
  private readonly disconnecting = new Set<Promise<void>>();
  private readonly queues = new Map<string, Queue>();
  private readonly fenced = new Set<string>();
  constructor(private readonly pool: MotorSqlPool, options: MotorPostgresOptions) {
    this.options = validateOptions(options);
    requireSafe(typeof pool?.connect === "function", "INVALID_CONFIGURATION");
  }
  private bounded(c: MotorSqlClient, deadline = Infinity): MotorSqlClient {
    let tainted = false;
    return {
      release: destroy => c.release(destroy || tainted),
      on: (event, listener) => c.on?.(event, listener),
      removeListener: (event, listener) => c.removeListener?.(event, listener),
      end: () => c.end(),
      query: async (text, values) => {
        const remaining = Math.min(this.options.limits.statementMs, deadline - Date.now());
        if (remaining <= 0) { tainted = true; throw new RepositoryFailure("STORAGE_UNAVAILABLE"); }
        let timer: ReturnType<typeof setTimeout> | undefined;
        try { return await Promise.race([c.query(text, values), new Promise<never>((_, reject) => {
          timer = setTimeout(() => { tainted = true; reject(new RepositoryFailure("STORAGE_UNAVAILABLE")); }, remaining);
        })]); } finally { clearTimeout(timer); }
      },
    };
  }
  private async connection(): Promise<MotorSqlClient> {
    let timedOut = false;
    // Install the listener before exposing a checked-out client to any caller.
    const opening = Promise.resolve().then(() => this.pool.connect()).then(raw => {
      if (typeof raw.on !== "function" || typeof raw.removeListener !== "function" || typeof raw.end !== "function") {
        raw.release(true); throw new RepositoryFailure("STORAGE_UNAVAILABLE");
      }
      let released = false, broken = false;
      const listeners = new Set<(error: unknown) => void>();
      let rejectFailure!: (error: unknown) => void;
      const failure = new Promise<never>((_, reject) => { rejectFailure = reject; });
      void failure.catch(() => {});
      const onError = () => {
        broken = true;
        const error = new RepositoryFailure("STORAGE_UNAVAILABLE");
        rejectFailure(error);
        for (const listener of listeners) listener(error);
      };
      raw.on("error", onError);
      const managed: MotorSqlClient = {
        on: (_event, listener) => { listeners.add(listener); if (broken) listener(new RepositoryFailure("STORAGE_UNAVAILABLE")); },
        removeListener: (_event, listener) => { listeners.delete(listener); },
        end: () => raw.end(),
        query: async (sql, values) => {
          if (released || broken) throw new RepositoryFailure("STORAGE_UNAVAILABLE");
          return Promise.race([raw.query(sql, values), failure]);
        },
        release: destroy => {
          if (released) return;
          released = true; listeners.clear();
          if (destroy || broken) {
            // pg-pool reinstalls its idle error listener on release(true). A
            // queued FATAL can then become an unhandled *pool* error. Keep the
            // client checked out and our listener installed until it is closed.
            const ending = raw.end().then(() => { raw.release(true); });
            this.disconnecting.add(ending);
            void ending.then(() => this.disconnecting.delete(ending), () => {
              this.stop(); // Keep a failed disconnect visible to close().
            });
          } else raw.release();
          // Destroyed clients retain the harmless central listener until GC:
          // late socket errors must not become unhandled EventEmitter errors.
          if (!destroy && !broken) raw.removeListener!("error", onError);
        },
      };
      return managed;
    });
    opening.then(c => { if (timedOut) c.release(true); }, () => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const connected = await Promise.race([opening, new Promise<never>((_, reject) => {
        timer = setTimeout(() => { timedOut = true; reject(new RepositoryFailure("STORAGE_UNAVAILABLE")); },
          this.options.limits.connectMs);
      })]);
      return this.bounded(connected);
    } catch { throw new RepositoryFailure("STORAGE_UNAVAILABLE");
    } finally { clearTimeout(timer); }
  }
  async start(): Promise<void> {
    requireSafe(!this.lease && !this.starting && !this.dead, "EXECUTOR_NOT_AVAILABLE");
    this.starting = true;
    let finished!: () => void;
    this.startupDone = new Promise(resolve => { finished = resolve; });
    let c: MotorSqlClient | undefined;
    try {
      // Fresh for every startup attempt, never accepted from caller options.
      // runtimeEpoch is a reusable label, not an executor ownership capability.
      const incarnation = randomBytes(32).toString("hex");
      c = await this.connection();
      requireSafe(!this.dead, "EXECUTOR_NOT_AVAILABLE");
      c.on?.("error", () => { this.stop(); c?.release(true); });
      await c.query(`SELECT set_config('statement_timeout',$1,false),
        set_config('search_path','pg_catalog,public,pg_temp',false)`, [`${this.options.limits.statementMs}ms`]);
      const guard = await c.query(`SELECT current_database() AS name,
        inet_server_addr() IS NULL AS private_socket,
        current_setting('listen_addresses') = '' AS tcp_disabled,
        shobj_description(oid,'pg_database') AS marker
        FROM pg_database WHERE datname=current_database()`);
      const row = guard.rows[0];
      requireSafe(row?.name === "sedad_motor_disposable" && row.private_socket === true &&
        row.tcp_disabled === true &&
        row.marker === `sedad-motor-disposable-v1:${this.options.isolationToken}`, "DISPOSABLE_TARGET_REQUIRED");
      const locked = await c.query("SELECT pg_try_advisory_lock($1::bigint) AS owned", [EXECUTOR_LOCK]);
      requireSafe(locked.rows[0]?.owned === true, "SINGLE_EXECUTOR_REQUIRED");
      // System startup fence, NOT command replay. Never reconstruct execution
      // eligibility merely because journal rows survived an earlier process.
      await c.query(`UPDATE motor_control_states
        SET storage_fenced=true, runtime_epoch=$3, executor_incarnation=$4, row_version=row_version+1
        WHERE environment=$1 AND pool_scope=$2`,
      [this.options.scope.environment, this.options.scope.poolScope, this.options.runtimeEpoch, incarnation]);
      requireSafe(!this.dead, "EXECUTOR_NOT_AVAILABLE");
      this.incarnation = incarnation;
      this.lease = c;
    } catch (error) {
      c?.release(true);
      throw error instanceof SimulationError ? error : new RepositoryFailure("STORAGE_UNAVAILABLE");
    } finally { this.starting = false; finished(); }
  }
  private stop(): void {
    this.dead = true;
    for (const transaction of this.transactions) transaction.abort();
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.stop();
    this.closing = (async () => {
      await this.startupDone;
      await Promise.all([...this.transactions].map(t => t.done));
      await Promise.all([...this.disconnecting]);
      const c = this.lease; this.lease = null;
      if (c) { try { await c.query("SELECT pg_advisory_unlock($1::bigint)", [EXECUTOR_LOCK]); }
        catch { /* Destroy a broken lease; never reconnect. */ }
        finally { c.release(true); } }
      await Promise.all([...this.disconnecting]);
    })();
    return this.closing;
  }
  withDevice<T>(target: Target, priority: "STOP" | "NORMAL",
    work: (transaction: DeviceTransaction) => Promise<T>): Promise<T> {
    exactObject(target, ["environment", "poolScope", "safetyNetDeviceId"]);
    requireSafe(target.environment === this.options.scope.environment &&
      target.poolScope === this.options.scope.poolScope && isId(target.safetyNetDeviceId), "ACCESS_DENIED");
    requireSafe(priority === "STOP" || priority === "NORMAL", "INVALID_INPUT");
    requireSafe(this.lease && !this.dead, "EXECUTOR_NOT_AVAILABLE");
    const ownedTarget = Object.freeze({ ...target }), key = scopeKey(ownedTarget);
    let q = this.queues.get(key);
    if (!q) { q = { busy: false, jobs: [] }; this.queues.set(key, q); }
    const queue = q;
    return new Promise<T>((resolve, reject) => {
      queue.jobs.push({ priority, run: async () => {
        try { resolve(await this.transaction(ownedTarget, work) as T); } catch (e) { reject(e); }
      } });
      if (!queue.busy) {
        queue.busy = true;
        queueMicrotask(() => { void this.drain(key, queue); });
      }
    });
  }
  private async drain(key: string, q: Queue): Promise<void> {
    while (q.jobs.length) {
      const stop = q.jobs.findIndex(j => j.priority === "STOP");
      await q.jobs.splice(stop < 0 ? 0 : stop, 1)[0].run();
    }
    this.queues.delete(key);
  }
  private keys(t: Target): string[] { return [t.environment, t.poolScope, t.safetyNetDeviceId]; }
  private async settings(c: MotorSqlClient): Promise<void> {
    await c.query(`SELECT set_config('search_path','pg_catalog,public,pg_temp',true),
      set_config('lock_timeout',$1,true), set_config('statement_timeout',$2,true),
      set_config('idle_in_transaction_session_timeout',$3,true)`,
    [this.options.limits.lockMs, this.options.limits.statementMs, this.options.limits.idleMs].map(x => `${x}ms`));
  }
  private async load(c: MotorSqlClient, t: Target): Promise<{
    state: DeviceState; version: number; storageFenced: boolean; pi: string;
  }> {
    const values = this.keys(t), state = emptyState();
    const a = await c.query(`SELECT a.pi_device_id, p.type AS pi_type, n.type AS net_type
      FROM pi_device_associations a JOIN pool_devices p ON p.id=a.pi_device_id
      JOIN pool_devices n ON n.id=a.safety_net_device_id
      WHERE a.safety_net_device_id=$1 FOR SHARE OF a,p,n`, [t.safetyNetDeviceId]);
    requireSafe(a.rows.length === 1 && a.rows[0].pi_type === "Raspberry Pi" &&
      a.rows[0].net_type === "Safety Net", "ASSOCIATION_MISSING");
    const pi = a.rows[0].pi_device_id as string;
    const head = await c.query(`SELECT * FROM motor_control_states
      WHERE environment=$1 AND pool_scope=$2 AND safety_net_device_id=$3 FOR UPDATE`, values);
    requireSafe(head.rows.length <= 1, "CORRUPT_MOTOR_STORAGE");
    const h = head.rows[0];
    if (h) {
      requireSafe(this.incarnation !== null && h.runtime_epoch === this.options.runtimeEpoch &&
        h.executor_incarnation === this.incarnation && typeof h.storage_fenced === "boolean",
        "EXECUTOR_NOT_AVAILABLE");
      state.counter = safeBigint(h.counter); state.lastTick = safeBigint(h.last_tick);
      state.controller = h.controller_journal;
    }
    const rows = async (table: string, order = "") => {
      // table/order are fixed adapter literals, never caller inputs.
      const r = await c.query(`SELECT * FROM ${table}
        WHERE environment=$1 AND pool_scope=$2 AND safety_net_device_id=$3 ${order}
        LIMIT ${this.options.limits.maxRows + 1}`, values);
      requireSafe(r.rows.length <= this.options.limits.maxRows, "CORRUPT_MOTOR_STORAGE"); return r.rows;
    };
    for (const r of await rows("motor_control_sessions")) {
      requireSafe(r.session_id === r.payload.id && r.pi_device_id === r.payload.piDeviceId &&
        r.boot_id === r.payload.bootId && r.generation === r.payload.generation &&
        r.active === r.payload.active && r.uart_sequence === r.payload.uartSequence &&
        r.event_sequence === r.payload.eventSequence, "CORRUPT_MOTOR_STORAGE");
      state.sessions.set(r.session_id, r.payload);
    }
    for (const r of await rows("motor_commands")) {
      requireSafe(r.command_id === r.payload.state.id && r.delivery_id === r.payload.state.deliveryId &&
        r.session_id === r.payload.sessionId && r.pi_device_id === r.payload.piDeviceId &&
        r.boot_id === r.payload.bootId && r.generation === r.payload.generation &&
        r.actor_user_id === r.payload.actor.id && r.status === r.payload.state.status &&
        r.action === r.payload.state.action && safeBigint(r.version) === r.payload.version, "CORRUPT_MOTOR_STORAGE");
      state.commands.set(r.command_id, r.payload);
      state.idempotency.set(canonical(["USER", r.actor_user_id, r.idempotency_key]),
        { fingerprint: r.request_fingerprint, receipt: r.creation_receipt });
    }
    for (const r of await rows("motor_command_events", "ORDER BY ordinal")) {
      requireSafe(safeBigint(r.ordinal) === state.events.length + 1 &&
        r.event_id === r.payload.id && r.command_id === r.payload.commandId &&
        r.kind === r.payload.kind && r.device_event_id === r.payload.deviceEventId, "CORRUPT_MOTOR_STORAGE");
      state.events.push(r.payload);
      if (r.device_event_id !== null) state.deviceEvents.set(r.device_event_id,
        { fingerprint: r.device_fingerprint, receipt: r.device_receipt });
      if (r.device_event_id !== null) {
        const frame = JSON.parse(r.device_fingerprint).frame;
        requireSafe(r.device_event_sequence === frame.sequence && r.session_id === frame.sessionId,
          "CORRUPT_MOTOR_STORAGE");
      }
    }
    validateState(state, t, this.options);
    // Any rebind is denied, including otherwise valid crossed associations.
    requireSafe([...state.sessions.values()].every(s => s.piDeviceId === pi), "ASSOCIATION_CHANGED");
    return { state, version: h ? safeBigint(h.row_version) : 0,
      storageFenced: Boolean(h?.storage_fenced) || this.fenced.has(scopeKey(t)), pi };
  }
  private async save(c: MotorSqlClient, t: Target, before: DeviceState, state: DeviceState,
    version: number, storageFenced: boolean, pi: string): Promise<void> {
    validateState(state, t, this.options); unchangedRecords(before, state);
    requireSafe([...state.sessions.values()].every(s => s.piDeviceId === pi), "ASSOCIATION_CHANGED");
    const k = this.keys(t);
    if (version === 0) await c.query(`INSERT INTO motor_control_states
      (environment,pool_scope,safety_net_device_id,counter,last_tick,runtime_epoch,executor_incarnation,storage_fenced,controller_journal)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [...k, state.counter, state.lastTick, this.options.runtimeEpoch, this.incarnation, storageFenced, state.controller]);
    // Retire old sessions/commands FIRST, before unique partial indexes admit replacements.
    const sessions = [...state.sessions.values()].sort((a,b) => Number(a.active)-Number(b.active));
    for (const s of sessions) if (canonical(s) !== canonical(before.sessions.get(s.id) ?? null)) {
      await c.query(`INSERT INTO motor_control_sessions
        (environment,pool_scope,safety_net_device_id,session_id,pi_device_id,boot_id,generation,
         active,uart_sequence,event_sequence,payload)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        ON CONFLICT(environment,pool_scope,safety_net_device_id,session_id)
        DO UPDATE SET active=excluded.active,uart_sequence=excluded.uart_sequence,
          event_sequence=excluded.event_sequence,payload=excluded.payload`,
      [...k, s.id, s.piDeviceId, s.bootId, s.generation, s.active, s.uartSequence, s.eventSequence, s]);
    }
    const commands = [...state.commands.values()].sort((a,b) =>
      Number(!["FAILED","EXPIRED","CONFIRMED"].includes(a.state.status)) -
      Number(!["FAILED","EXPIRED","CONFIRMED"].includes(b.state.status)));
    for (const cmd of commands) if (canonical(cmd) !== canonical(before.commands.get(cmd.state.id) ?? null)) {
      const r = [...state.idempotency.values()].find(x => x.receipt.command.state.id === cmd.state.id)!;
      const request = JSON.parse(r.fingerprint).request;
      if (!before.commands.has(cmd.state.id)) await c.query(`INSERT INTO motor_commands
        (environment,pool_scope,safety_net_device_id,command_id,delivery_id,session_id,pi_device_id,
         boot_id,generation,actor_user_id,action,status,version,payload,
         idempotency_key,request_fingerprint,creation_receipt)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [...k, cmd.state.id, cmd.state.deliveryId, cmd.sessionId, cmd.piDeviceId, cmd.bootId,
        cmd.generation, cmd.actor.id, cmd.state.action, cmd.state.status, cmd.version,
        cmd, request.idempotencyKey, r.fingerprint, r.receipt]);
      else await c.query(`UPDATE motor_commands SET status=$5,version=$6,payload=$7
        WHERE environment=$1 AND pool_scope=$2 AND safety_net_device_id=$3 AND command_id=$4`,
      [...k, cmd.state.id, cmd.state.status, cmd.version, cmd]);
    }
    for (let i = before.events.length; i < state.events.length; i++) {
      const e = state.events[i], r = e.deviceEventId ? state.deviceEvents.get(e.deviceEventId)! : null;
      const frame = r ? JSON.parse(r.fingerprint).frame : null;
      await c.query(`INSERT INTO motor_command_events
        (environment,pool_scope,safety_net_device_id,event_id,ordinal,command_id,session_id,kind,payload,
         device_event_id,device_event_sequence,device_fingerprint,device_receipt)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [...k, e.id, i + 1, e.commandId, state.commands.get(e.commandId)!.sessionId,
        e.kind, e, e.deviceEventId, frame?.sequence ?? null, r?.fingerprint ?? null, r?.receipt ?? null]);
    }
    if (version > 0) {
      const updated = await c.query(`UPDATE motor_control_states SET counter=$4,last_tick=$5,
        storage_fenced=$6,controller_journal=$7,row_version=row_version+1
        WHERE environment=$1 AND pool_scope=$2 AND safety_net_device_id=$3
          AND row_version=$8 AND runtime_epoch=$9 AND executor_incarnation=$10`,
      [...k, state.counter, state.lastTick, storageFenced, state.controller, version,
        this.options.runtimeEpoch, this.incarnation]);
      requireSafe(updated.rowCount === 1, "EXECUTOR_NOT_AVAILABLE");
    }
  }
  private async persistFence(t: Target): Promise<void> {
    const incarnation = this.incarnation;
    if (incarnation === null) return; // Never fence without acquired ownership.
    let c: MotorSqlClient | undefined;
    try {
      c = await this.connection();
      await c.query("BEGIN"); await this.settings(c);
      await c.query(`UPDATE motor_control_states SET storage_fenced=true,row_version=row_version+1
        WHERE environment=$1 AND pool_scope=$2 AND safety_net_device_id=$3
          AND runtime_epoch=$4 AND executor_incarnation=$5`,
      [...this.keys(t), this.options.runtimeEpoch, incarnation]);
      await c.query("COMMIT");
    } catch { if (c) { try { await c.query("ROLLBACK"); } catch {} } }
    finally { c?.release(true); }
  }
  private async transaction<T>(t: Target, work: (transaction: DeviceTransaction) => Promise<T>): Promise<T> {
    requireSafe(this.lease && !this.dead, "EXECUTOR_NOT_AVAILABLE");
    let c: MotorSqlClient | undefined, commitSent = false, active = true, skip = false,
      recover = false, requestedFence = false, inWork = false;
    let finish!: () => void, rejectAbort!: (error: unknown) => void, aborted = false;
    const cancelled = new Promise<never>((_, reject) => { rejectAbort = reject; });
    void cancelled.catch(() => {});
    const slot = {
      done: new Promise<void>(resolve => { finish = resolve; }),
      abort: () => {
        if (aborted) return;
        aborted = true; active = false;
        c?.release(true);
        rejectAbort(new RepositoryFailure("STORAGE_UNAVAILABLE"));
      },
    };
    this.transactions.add(slot);
    const owned = () => {
      if (aborted || this.dead) throw new RepositoryFailure("STORAGE_UNAVAILABLE");
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = Date.now() + this.options.limits.operationMs;
    try {
      await Promise.race([this.lease.query("SELECT 1").catch(() => {
        this.stop(); throw new RepositoryFailure("STORAGE_UNAVAILABLE");
      }), cancelled]);
      const opening = this.connection();
      // Cancellation may finish before acquisition; never leak a late client.
      void opening.then(client => { if (aborted) client.release(true); }, () => {});
      const connected = this.bounded(await Promise.race([opening, cancelled]), deadline);
      c = {
        ...connected,
        query: (sql, values) => {
          owned();
          return Promise.race([connected.query(sql, values), cancelled]);
        },
      };
      c.on?.("error", slot.abort);
      owned();
      await c.query("BEGIN"); await this.settings(c);
      const key = createHash("sha256").update(scopeKey(t)).digest().readBigInt64BE().toString();
      await c.query("SELECT pg_advisory_xact_lock($1::bigint)", [key]);
      const loaded = await this.load(c, t), state = structuredClone(loaded.state);
      const guard = () => requireSafe(active, "TRANSACTION_CLOSED");
      inWork = true;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          slot.abort(); reject(new RepositoryFailure("STORAGE_UNAVAILABLE"));
        }, Math.max(1, deadline - Date.now()));
      });
      const result = await Promise.race([Promise.resolve().then(() => { owned(); return work({
        state, storageFenced: loaded.storageFenced,
        skipCommit: () => { guard(); skip = true; },
        fence: () => { guard(); requestedFence = true; this.fenced.add(scopeKey(t)); },
        recovered: () => { guard(); recover = true; },
      }); }), timeout, cancelled]);
      active = false; inWork = false;
      owned();
      if (skip) {
        await c.query("ROLLBACK");
        if (requestedFence) await this.persistFence(t);
        owned();
        return result as T;
      }
      const detached = structuredClone(state);
      if (recover) requireSafe([...detached.sessions.values()].some(s => s.active &&
        !loaded.state.sessions.has(s.id)), "INVALID_RECOVERY");
      await this.save(c, t, loaded.state, detached, loaded.version,
        recover ? false : loaded.storageFenced || this.fenced.has(scopeKey(t)), loaded.pi);
      owned();
      commitSent = true; await c.query("COMMIT");
      owned();
      if (recover) this.fenced.delete(scopeKey(t));
      return result as T;
    } catch (error) {
      active = false;
      if (c) { try { await c.query("ROLLBACK"); } catch { c.release(true); c = undefined; } }
      const expected = !aborted && !this.dead && inWork && error instanceof SimulationError && !corruptCodes.has(error.code);
      if (!expected || this.fenced.has(scopeKey(t))) {
        this.fenced.add(scopeKey(t));
        c?.release(true); c = undefined;
        await this.persistFence(t);
      }
      if (commitSent) throw new RepositoryFailure("COMMIT_OUTCOME_UNKNOWN");
      if (error instanceof SimulationError || error instanceof RepositoryFailure) throw error;
      throw new RepositoryFailure("STORAGE_UNAVAILABLE");
    } finally {
      active = false; clearTimeout(timer);
      c?.removeListener?.("error", slot.abort); c?.release();
      this.transactions.delete(slot); finish();
    }
  }
}
