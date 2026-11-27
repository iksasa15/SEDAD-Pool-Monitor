/**
 * Unregistered storage adapter. Inject a pool; no driver import, environment,
 * singleton, telemetry subscription, policy activation or database fallback.
 */
import { createHash, randomUUID } from "node:crypto";
import type {
  AlarmRepository, AlarmRepositoryDependencies, AlarmRuleTransaction,
  AlarmPolicyTransaction, AtomicRuleWrite, PageRequest, PolicyApprovalCommand,
} from "../alarm-repository";
import {
  AlarmPersistenceError, denyApproval,
} from "../../services/alarms/persistence-types";
import type {
  RuleContext, PolicyReference, ExpectedVersions, StoredRuleState, StoredDraftPolicy,
  StoredIncident, StoredTransition, DeepReadonly, VerifiedActorProvenance,
} from "../../services/alarms/persistence-types";
import { decodePostgresTimestamp } from "../../services/alarms/persistence-codecs";
import {
  POLICY_COLUMNS, STATE_COLUMNS, INCIDENT_COLUMNS, TRANSITION_COLUMNS,
} from "./postgres-types";
import {
  decodeDraftPolicyRow, decodeHistoricalPolicyRow, encodePolicyRow,
  decodeIncidentRow, encodeIncidentRow, decodeRuleStateRow, encodeRuleStateRow,
  decodeTransitionRow, encodeTransitionRow,
} from "./postgres-row-mappers";
import {
  scope, text, integer, expectations, decoded, invalid, conflict, same,
  checkExpected, normalizeWrite, validateWrite, validateHistory,
} from "./postgres-alarm-validation";
import {
  AlarmIncidentActionError, actionRequest, actionActor, actionFingerprint, actionWrite,
} from "./incident-action";
import type { IncidentActionAuthorizer, IncidentActionReceipt, IncidentActionRequest } from "./incident-action";

export interface AlarmSqlResult { rows: Record<string, unknown>[]; rowCount: number | null }
export interface AlarmSqlConnection {
  query(sql: string, values?: unknown[]): Promise<AlarmSqlResult>;
  release(destroy?: boolean): void;
}
export interface AlarmSqlPool { connect(): Promise<AlarmSqlConnection> }
export interface PostgresAlarmOptions extends Partial<AlarmRepositoryDependencies> {
  readonly now: () => number;
  /** Trusted request-bound verification seam. Absent => all actor writes denied. */
  readonly verifyActor?: (actor: VerifiedActorProvenance, context: RuleContext) => Promise<boolean>;
  /** Trusted current-request authorization. Absent => incident actions/replays denied. */
  readonly authorizeIncidentAction?: IncidentActionAuthorizer;
  readonly limits: {
    readonly lockMs: number; readonly statementMs: number;
    readonly idleMs: number; readonly operationMs: number; readonly acquireMs: number;
  };
}
export class AlarmPostgresUnavailable extends Error {
  constructor(readonly code: "STORAGE_UNAVAILABLE" | "COMMIT_OUTCOME_UNKNOWN" = "STORAGE_UNAVAILABLE") {
    super(code === "COMMIT_OUTCOME_UNKNOWN" ?
      "Alarm commit outcome is unknown; reload before retrying." : "Alarm storage is unavailable.");
    this.name = "AlarmPostgresUnavailable";
  }
}
const K = ["environment", "pool_scope", "device_id", "rule_key"] as const;
const tables = {
  policies: ["public.alarm_policies", POLICY_COLUMNS],
  states: ["public.alarm_rule_states", STATE_COLUMNS],
  incidents: ["public.sensor_incidents", INCIDENT_COLUMNS],
  transitions: ["public.sensor_incident_transitions", TRANSITION_COLUMNS],
} as const;
const where = K.map((key, n) => `${key}=$${n + 1}`).join(" AND ");
const values = (c: RuleContext): unknown[] => [c.environment, c.poolScope, c.deviceId, c.ruleKey];
const projection = (columns: readonly string[]) => columns.join(",");
function reference(r: PolicyReference): void { if (!r) invalid(); text(r.policyId); integer(r.revision, 1); }
function sanitized(error: unknown): Error {
  if (error instanceof AlarmPersistenceError || error instanceof AlarmPostgresUnavailable) return error;
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "23505") return new AlarmPersistenceError("VERSION_CONFLICT");
  if (typeof code === "string" && /^(22|23)/.test(code)) return new AlarmPersistenceError("INVALID_STORAGE_DATA");
  return new AlarmPostgresUnavailable();
}
/** Signed 64-bit, deterministic, domain-versioned; a collision only over-serializes. */
export function alarmRuleLockKey(ctx: RuleContext): string {
  const c = scope(ctx);
  return createHash("sha256").update(JSON.stringify([
    "sedad.alarm.rule-lock", 1, c.environment, c.poolScope, c.deviceId, c.ruleKey,
  ])).digest().readBigInt64BE().toString();
}
function validateLimits(input: unknown): PostgresAlarmOptions["limits"] {
  const limits = { lockMs: 0, statementMs: 0, idleMs: 0, operationMs: 0, acquireMs: 0 };
  if (!input || typeof input !== "object" ||
      Object.getPrototypeOf(input) !== Object.prototype ||
      Reflect.ownKeys(input).length !== Object.keys(limits).length) invalid();
  for (const key of Object.keys(limits) as (keyof typeof limits)[]) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor || !("value" in descriptor)) invalid();
    integer(descriptor.value, 1);
    // Both Node timers and PostgreSQL millisecond timeout GUCs use signed int32.
    // Larger values can otherwise overflow/clamp into effectively immediate timers.
    if (descriptor.value > 2_147_483_647) invalid();
    limits[key] = descriptor.value;
  }
  return Object.freeze(limits);
}
export class PostgresAlarmRepository implements AlarmRepository {
  private readonly options: PostgresAlarmOptions;
  constructor(private readonly pool: AlarmSqlPool, options: PostgresAlarmOptions) {
    const descriptor = options && Object.getOwnPropertyDescriptor(options, "limits");
    if (!descriptor || !("value" in descriptor)) invalid();
    const limits = validateLimits(descriptor.value);
    this.options = Object.freeze({ ...options, limits });
  }
  private async acquire(): Promise<AlarmSqlConnection> {
    let expired = false, timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.pool.connect().then(client => {
          if (expired) { client.release(true); throw new AlarmPostgresUnavailable(); }
          return client;
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => { expired = true; reject(new AlarmPostgresUnavailable()); },
            this.options.limits.acquireMs);
        }),
      ]);
    } catch (error) { throw sanitized(error); }
    finally { clearTimeout(timer); }
  }
  private async read<T>(operation: (db: AlarmSqlConnection) => Promise<T>): Promise<T> {
    const db = await this.acquire();
    let destroy = false;
    try {
      await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await db.query("SELECT set_config('statement_timeout',$1,true),set_config('lock_timeout',$2,true)",
        [`${this.options.limits.statementMs}ms`, `${this.options.limits.lockMs}ms`]);
      const result = await operation(db);
      await db.query("COMMIT");
      return result;
    } catch (error) {
      try { await db.query("ROLLBACK"); } catch { destroy = true; }
      throw sanitized(error);
    } finally { db.release(destroy); }
  }
  private async policy(db: AlarmSqlConnection, c: RuleContext, r: PolicyReference, lock = false) {
    reference(r);
    const result = await db.query(`SELECT ${projection(POLICY_COLUMNS)} FROM public.alarm_policies
      WHERE ${where} AND policy_id=$5 AND revision=$6${lock ? " FOR SHARE" : ""}`,
    [...values(c), r.policyId, String(r.revision)]);
    if (!result.rows.length) return null;
    const raw = result.rows[0];
    return raw.approval_state === "Draft" ? decoded(decodeDraftPolicyRow(raw, c)) :
      decoded(decodeHistoricalPolicyRow(raw, c));
  }
  private async incident(db: AlarmSqlConnection, c: RuleContext, id: string) {
    text(id);
    const result = await db.query(`SELECT ${projection(INCIDENT_COLUMNS)} FROM public.sensor_incidents
      WHERE ${where} AND incident_id=$5`, [...values(c), id]);
    return result.rows.length ? decoded(decodeIncidentRow(result.rows[0], c)) : null;
  }
  private async state(db: AlarmSqlConnection, c: RuleContext, lock = true) {
    // Explicit projections preserve BIGINT strings; row_to_json/to_jsonb would
    // allow JSON.parse to round integers before the mapper can reject them.
    const select = [
      ...STATE_COLUMNS.map(key => `s.${key} AS s_${key}`),
      ...INCIDENT_COLUMNS.map(key => `i.${key} AS i_${key}`),
    ].join(",");
    const result = await db.query(`SELECT ${select} FROM public.alarm_rule_states s
      LEFT JOIN public.sensor_incidents i ON ${K.map(k => `i.${k}=s.${k}`).join(" AND ")}
      AND i.incident_id=s.latest_incident_id
      WHERE ${K.map((k, n) => `s.${k}=$${n + 1}`).join(" AND ")}${lock ? " FOR UPDATE OF s" : ""}`, values(c));
    if (!result.rows.length) return null;
    const raw = result.rows[0];
    const state = Object.fromEntries(STATE_COLUMNS.map(k => [k, raw[`s_${k}`]]));
    const incident = raw.i_schema_version === null ? null :
      Object.fromEntries(INCIDENT_COLUMNS.map(k => [k, raw[`i_${k}`]]));
    return decoded(decodeRuleStateRow(state, incident, c));
  }
  private async history(db: AlarmSqlConnection, c: RuleContext, id: string) {
    const result = await db.query(`SELECT ${projection(TRANSITION_COLUMNS)}
      FROM public.sensor_incident_transitions WHERE ${where} AND incident_id=$5
      ORDER BY resulting_version`, [...values(c), id]);
    return result.rows.map(row => decoded(decodeTransitionRow(row, c)));
  }
  private async action(db: AlarmSqlConnection, c: RuleContext, id: string, key: string) {
    text(id); text(key);
    const result = await db.query(`SELECT ${projection(TRANSITION_COLUMNS)}
      FROM public.sensor_incident_transitions WHERE ${where} AND incident_id=$5 AND idempotency_key=$6`,
    [...values(c), id, key]);
    return result.rows.length ? decoded(decodeTransitionRow(result.rows[0], c)) : null;
  }
  getPolicy(context: RuleContext, ref: PolicyReference) {
    const c = scope(context), r = { ...ref }; reference(r);
    return this.read(db => this.policy(db, c, r));
  }
  getIncident(context: RuleContext, id: string) {
    const c = scope(context); text(id);
    return this.read(db => this.incident(db, c, id));
  }
  /** Scoped read-only snapshot for service membership checks and action versions. */
  getRuleState(context: RuleContext) {
    const c = scope(context);
    return this.read(async db => {
      const state = await this.state(db, c, false);
      if (state?.latestIncident) validateHistory(state.latestIncident,
        await this.history(db, c, state.latestIncident.incident.id));
      return state;
    });
  }
  private async list<T>(
    c: RuleContext, page: PageRequest, table: "incidents" | "transitions",
    decode: (row: unknown) => DeepReadonly<T>, incidentId?: string,
  ) {
    integer(page.limit, 1); if (page.limit > 100) invalid();
    if (page.cursor !== null) text(page.cursor);
    // Cursor is a scoped anchor ID, never interpolated SQL or an offset.
    const [name, columns] = tables[table];
    const order = table === "incidents" ? ["activated_at_ms", "incident_id"] : ["resulting_version", "transition_id"];
    return this.read(async db => {
      const args = values(c);
      let suffix = "";
      if (incidentId !== undefined) { text(incidentId); args.push(incidentId); suffix += " AND incident_id=$5"; }
      if (page.cursor !== null) {
        const anchor = await db.query(`SELECT ${projection(columns)} FROM ${name} WHERE ${where}${suffix}
          AND ${order[1]}=$${args.length + 1}`, [...args, page.cursor]);
        if (!anchor.rows.length) throw new AlarmPersistenceError("NOT_FOUND");
        decode(anchor.rows[0]); // A corrupt anchor is not a valid pagination cursor.
        args.push(anchor.rows[0][order[0]], page.cursor);
        suffix += ` AND (${order.join(",")}) < ($${args.length - 1},$${args.length})`;
      }
      args.push(page.limit + 1);
      const result = await db.query(`SELECT ${projection(columns)} FROM ${name}
        WHERE ${where}${suffix} ORDER BY ${order[0]} DESC,${order[1]} COLLATE "C" DESC LIMIT $${args.length}`, args);
      const mapped = result.rows.map(decode);
      const hasMore = mapped.length > page.limit;
      const records = Object.freeze(mapped.slice(0, page.limit));
      return Object.freeze({ records, nextCursor: hasMore ?
        String(result.rows[page.limit - 1][order[1]]) : null });
    });
  }
  listIncidents(context: RuleContext, page: PageRequest) {
    const c = scope(context);
    return this.list<StoredIncident>(c, page, "incidents",
      row => decoded(decodeIncidentRow(row, c)));
  }
  listTransitions(context: RuleContext, incidentId: string, page: PageRequest) {
    text(incidentId);
    const c = scope(context);
    return this.list<StoredTransition>(c, page, "transitions",
      row => decoded(decodeTransitionRow(row, c)), incidentId);
  }
  private async insert(db: AlarmSqlConnection, table: keyof typeof tables, row: Readonly<Record<string, unknown>>) {
    const [name, columns] = tables[table];
    // pg treats JS arrays as SQL arrays: only retired_policy_ids is an array
    // parameter. JSON objects are JSON-serialized by the driver, not SQL literals.
    const result = await db.query(`INSERT INTO ${name} (${projection(columns)})
      VALUES (${columns.map((_, i) => `$${i + 1}`).join(",")})`, columns.map(k => row[k]));
    if (result.rowCount !== 1) invalid();
  }
  private async update(
    db: AlarmSqlConnection, table: "states" | "incidents", row: Readonly<Record<string, unknown>>,
    old: DeepReadonly<StoredRuleState> | DeepReadonly<StoredIncident>, expected: ExpectedVersions,
  ) {
    const [name, columns] = tables[table];
    const fields = columns.filter(k => !["schema_version", ...K].includes(k));
    const args = fields.map(k => row[k]);
    const offset = args.length;
    args.push(...values((old as StoredRuleState).context));
    let extra: string;
    if (table === "states") {
      args.push(String((old as StoredRuleState).rowVersion));
      extra = ` AND row_version=$${args.length}`;
    } else {
      const i = (old as StoredIncident).incident;
      args.push(i.id, String(i.version), String(i.lastEventAt));
      extra = ` AND incident_id=$${args.length - 2} AND incident_version=$${args.length - 1} AND last_event_at_ms=$${args.length}`;
    }
    const result = await db.query(`UPDATE ${name} SET ${fields.map((k, n) => `${k}=$${n + 1}`).join(",")}
      WHERE ${K.map((k, n) => `${k}=$${offset + n + 1}`).join(" AND ")}${extra}`, args);
    if (result.rowCount !== 1) conflict(expected);
  }
  private async transaction<T, H>(
    c: RuleContext, build: (db: AlarmSqlConnection, guard: <R>(fn: () => Promise<R>) => Promise<R>) =>
      Promise<{ handle: H; finish: () => Promise<void> }>,
    work: (handle: H) => Promise<T>,
    onError: (error: unknown) => Error = sanitized,
  ): Promise<T> {
    const db = await this.acquire();
    let active = true, poison: unknown, failed = false, commitSent = false, destroy = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pending = new Set<Promise<unknown>>();
    let tail: Promise<unknown> = Promise.resolve();
    const guard = <R>(fn: () => Promise<R>): Promise<R> => {
      if (!active) return Promise.reject(new AlarmPersistenceError("TRANSACTION_CLOSED"));
      const operation = tail.then(async () => {
        if (!active) throw new AlarmPersistenceError("TRANSACTION_CLOSED");
        if (failed) throw poison;
        return fn();
      }).catch(error => { poison = error; failed = true; throw error; });
      pending.add(operation);
      operation.then(() => pending.delete(operation), () => pending.delete(operation));
      tail = operation.catch(() => {});
      return operation;
    };
    try {
      await db.query("BEGIN");
      await db.query("SELECT set_config('search_path','pg_catalog,public',true), " +
        "set_config('lock_timeout',$1,true),set_config('statement_timeout',$2,true)," +
        "set_config('idle_in_transaction_session_timeout',$3,true)", [
        `${this.options.limits.lockMs}ms`, `${this.options.limits.statementMs}ms`, `${this.options.limits.idleMs}ms`,
      ]);
      await db.query("SELECT pg_advisory_xact_lock($1::bigint)", [alarmRuleLockKey(c)]);
      const { handle, finish } = await build(db, guard);
      const result = await Promise.race([
        Promise.resolve().then(() => work(handle)),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new AlarmPostgresUnavailable()), this.options.limits.operationMs);
        }),
      ]);
      if (pending.size) throw new AlarmPersistenceError("TRANSACTION_CLOSED");
      if (failed) throw poison;
      active = false;
      await finish();
      commitSent = true;
      await db.query("COMMIT");
      return result;
    } catch (error) {
      active = false;
      await Promise.allSettled([...pending]);
      try { await db.query("ROLLBACK"); } catch { destroy = true; }
      if (commitSent) { destroy = true; throw new AlarmPostgresUnavailable("COMMIT_OUTCOME_UNKNOWN"); }
      throw onError(error);
    } finally {
      active = false; clearTimeout(timer); db.release(destroy);
    }
  }
  withRuleTransaction<T>(
    context: RuleContext, input: ExpectedVersions, work: (tx: AlarmRuleTransaction) => Promise<T>,
  ): Promise<T> {
    const c = scope(context), expected = expectations(input);
    return this.transaction<T, AlarmRuleTransaction>(c, async (db, guard) => {
      const prior = await this.state(db, c);
      if (prior?.latestIncident) validateHistory(prior.latestIncident,
        await this.history(db, c, prior.latestIncident.incident.id));
      checkExpected(prior, expected);
      let written: DeepReadonly<StoredRuleState> | null = null;
      const handle: AlarmRuleTransaction = Object.freeze({
        context: c,
        loadState: () => guard(async () => {
          const current = written ?? prior;
          return current ? { kind: "present" as const, state: current } : { kind: "missing" as const };
        }),
        getPolicy: (r: PolicyReference) => guard(() => this.policy(db, c, r, true)),
        getIncident: (id: string) => guard(() => this.incident(db, c, id)),
        findActionTransition: (id: string, key: string) => guard(() => this.action(db, c, id, key)),
        writeAtomically: (input: AtomicRuleWrite) => {
          // Capture and decode before enqueueing so caller mutation cannot change it.
          let change: AtomicRuleWrite;
          try { change = normalizeWrite(input, c); }
          catch (error) { return guard(async () => { throw error; }); }
          return guard(async () => {
            if (written) invalid(); // Exactly one CAS batch per generic transaction.
            validateWrite(prior, change);
            const selected = await this.policy(db, c,
              { policyId: change.state.state.policyId, revision: change.state.state.policyRevision }, true);
            if (!selected || (change.state.state.lastObservedAt !== null && selected.approvalState !== "Approved")) invalid();
            if (change.kind === "incident-transition") {
              const h = change.transition;
              if (h.idempotency && await this.action(db, c, h.transition.incidentId, h.idempotency.key)) {
                // Generic transactions never bypass stale version checks or return
                // a replay receipt; executeIncidentAction is the separate boundary.
                conflict(expected);
              }
              const previousHistory = prior?.latestIncident?.incident.id === h.transition.incidentId ?
                await this.history(db, c, h.transition.incidentId) : [];
              validateHistory(change.incident, [...previousHistory, h]);
              if (h.transition.from === null) {
                if (await this.incident(db, c, change.incident.incident.id)) conflict(expected);
                await this.insert(db, "incidents", decoded(encodeIncidentRow(change.incident, c)));
              } else {
                await this.update(db, "incidents", decoded(encodeIncidentRow(change.incident, c)),
                  prior!.latestIncident!, expected);
              }
              await this.insert(db, "transitions", decoded(encodeTransitionRow(h, c)));
            } else if (change.kind === "incident-update") {
              await this.update(db, "incidents", decoded(encodeIncidentRow(change.incident, c)),
                prior!.latestIncident!, expected);
            }
            const stateRow = decoded(encodeRuleStateRow(change.state, c));
            if (prior) await this.update(db, "states", stateRow, prior, expected);
            else await this.insert(db, "states", stateRow);
            written = change.state;
          });
        },
      });
      return { handle, finish: async () => {
        const actual = await this.state(db, c);
        if (!same(actual, written ?? prior)) conflict(expected);
        if (actual?.latestIncident) validateHistory(actual.latestIncident,
          await this.history(db, c, actual.latestIncident.incident.id));
      } };
    }, work);
  }
  /**
   * Separate authorized action operation. Generic transaction/version semantics
   * above remain unchanged. Receipt lookup precedes ALL current-state reads.
   */
  async executeIncidentAction(
    context: RuleContext, input: IncidentActionRequest,
  ): Promise<IncidentActionReceipt> {
    const c = scope(context), request = actionRequest(input);
    if (!this.options.authorizeIncidentAction) throw new AlarmIncidentActionError("ACTION_DENIED");
    let verified: VerifiedActorProvenance | null;
    try { verified = await this.options.authorizeIncidentAction(c, request); }
    catch { throw new AlarmIncidentActionError("ACTION_AUTH_UNAVAILABLE"); }
    const actor = actionActor(verified, c), fingerprint = actionFingerprint(c, request, actor);
    return this.transaction<IncidentActionReceipt, () => Promise<IncidentActionReceipt>>(c, async (db, guard) => ({
      handle: () => guard(async (): Promise<IncidentActionReceipt> => {
        const saved = await this.action(db, c, request.incidentId, request.idempotencyKey);
        if (saved) {
          if (saved.idempotency?.requestFingerprint !== fingerprint)
            throw new AlarmIncidentActionError("IDEMPOTENCY_CONFLICT");
          // Fail closed against a contradictory stored receipt, not only its hash.
          const target = request.action === "acknowledge" ? "Acknowledged" : "False alarm";
          if (saved.transition.to !== target || saved.transition.reason !== request.reason ||
              saved.resultingVersion !== request.expected.incidentVersion + 1 ||
              !same(saved.actor, { environment: actor.environment, issuer: actor.issuer,
                subject: actor.subject, internalUserId: actor.internalUserId })) invalid();
          return saved;
        }
        const prior = await this.state(db, c);
        if (prior?.latestIncident) validateHistory(prior.latestIncident,
          await this.history(db, c, prior.latestIncident.incident.id));
        checkExpected(prior, request.expected);
        if (!prior || prior.latestIncidentId !== request.incidentId || !prior.latestIncident)
          throw new AlarmPersistenceError("NOT_FOUND");
        const at = decoded(decodePostgresTimestamp(this.options.now()));
        const change = normalizeWrite(actionWrite(c, request, actor, prior, at, randomUUID(), fingerprint), c);
        if (change.kind !== "incident-transition") invalid();
        validateWrite(prior, change);
        const selected = await this.policy(db, c,
          { policyId: change.state.state.policyId, revision: change.state.state.policyRevision }, true);
        if (!selected || selected.approvalState !== "Approved") invalid();
        validateHistory(change.incident, [
          ...await this.history(db, c, request.incidentId), change.transition,
        ]);
        await this.update(db, "incidents", decoded(encodeIncidentRow(change.incident, c)),
          prior.latestIncident, request.expected);
        // The append-only transition row, including its key/fingerprint, is the
        // receipt. This insert and both CAS updates share this transaction/lock.
        await this.insert(db, "transitions", decoded(encodeTransitionRow(change.transition, c)));
        await this.update(db, "states", decoded(encodeRuleStateRow(change.state, c)),
          prior, request.expected);
        const actual = await this.state(db, c);
        if (!same(actual, change.state)) conflict(request.expected);
        validateHistory(actual!.latestIncident!,
          await this.history(db, c, request.incidentId));
        const receipt = await this.action(db, c, request.incidentId, request.idempotencyKey);
        if (!same(receipt, change.transition)) invalid();
        return receipt!;
      }),
      finish: async () => {},
    }), execute => execute(), error =>
      error instanceof AlarmIncidentActionError ? error : sanitized(error));
  }
  withPolicyTransaction<T>(
    context: RuleContext, work: (tx: AlarmPolicyTransaction) => Promise<T>,
  ): Promise<T> {
    const c = scope(context);
    return this.transaction<T, AlarmPolicyTransaction>(c, async (db, guard) => ({
      handle: Object.freeze({
        context: c,
        getPolicy: (r: PolicyReference) => guard(() => this.policy(db, c, r, true)),
        insertDraft: (candidate: DeepReadonly<StoredDraftPolicy>, actor: VerifiedActorProvenance) => guard(async () => {
          if (!this.options.verifyActor || await this.options.verifyActor(actor, c) !== true)
            throw new AlarmPersistenceError("APPROVAL_DENIED");
          const createdActor = { environment: actor.environment, issuer: actor.issuer,
            subject: actor.subject, internalUserId: actor.internalUserId };
          const policy = decoded(decodeDraftPolicyRow(decoded(encodePolicyRow({
            ...candidate, createdAt: decoded(decodePostgresTimestamp(this.options.now())), createdActor,
          }, c)), c));
          if (policy.rowVersion !== 1) invalid();
          if (await this.policy(db, c, policy, true)) throw new AlarmPersistenceError("VERSION_CONFLICT");
          await this.insert(db, "policies", decoded(encodePolicyRow(policy, c)));
        }),
        approveDraft: (_r: PolicyReference, command: PolicyApprovalCommand) => guard(async () => {
          if (!this.options.verifyActor || await this.options.verifyActor(command.actor, c) !== true)
            throw new AlarmPersistenceError("APPROVAL_DENIED");
          await (this.options.approvalAuthorizer ?? denyApproval)(command.actor, c);
          // Phase 1 ApprovalCapability has ONLY allowed:false. No positive branch
          // may be invented, even if an untyped injector returns allowed:true.
          throw new AlarmPersistenceError("APPROVAL_DENIED");
        }),
      }),
      finish: async () => {},
    }), work);
  }
}
