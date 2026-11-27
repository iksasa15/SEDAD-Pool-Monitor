import type {
  SensorIncident, SensorIncidentTransition, SensorIncidentActionInput,
} from "@workspace/api-zod";
import type { AlarmRepository, PageRequest } from "../../repositories/alarm-repository";
import type { IncidentActionAuthorizer, IncidentActionRequest, IncidentActionReceipt } from "../../repositories/alarms/incident-action";
import { AlarmIncidentActionError, actionRequest } from "../../repositories/alarms/incident-action";
import { AlarmPostgresUnavailable } from "../../repositories/alarms/postgres-alarm-repository";
import { text } from "../../repositories/alarms/postgres-alarm-validation";
import { AlarmPersistenceError } from "./persistence-types";
import type { DeepReadonly, RuleContext, StoredIncident, StoredRuleState, StoredTransition } from "./persistence-types";
import { isSensorIncidentAccess } from "./sensor-incident-access";
import type { SensorIncidentAccess, SensorIncidentActionPermission } from "./sensor-incident-access";

export class SensorIncidentServiceError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
export interface SensorIncidentRepository extends Pick<AlarmRepository,
  "getIncident" | "listIncidents" | "listTransitions"> {
  getRuleState(context: RuleContext): Promise<DeepReadonly<StoredRuleState> | null>;
  executeIncidentAction(context: RuleContext, input: IncidentActionRequest): Promise<IncidentActionReceipt>;
}
export type SensorIncidentSession = () => Promise<SensorIncidentAccess | null>;
export interface SensorIncidentServiceOptions {
  /** No default operational store or connection. Request-bound authorization only. */
  readonly repository?: (authorize: IncidentActionAuthorizer) => SensorIncidentRepository;
  readonly authorizeAction?: SensorIncidentActionPermission;
}
export interface SensorIncidentTarget { readonly deviceId: string; readonly ruleKey: string }
function badRequest(): never {
  throw new SensorIncidentServiceError(400, "BAD_REQUEST", "The sensor incident request is invalid.");
}
function selector(input: string): string {
  try { text(input); } catch { badRequest(); }
  if (input.length > 256 || /[/\\?#]/.test(input)) badRequest();
  return input;
}
function incidentDto(record: DeepReadonly<StoredIncident>): SensorIncident {
  const i = record.incident;
  return { source: "sensor-incident", id: i.id, deviceId: record.context.deviceId,
    ruleKey: record.context.ruleKey, status: i.status, version: i.version,
    policyId: i.policyId, policyRevision: i.policyRevision, activatedAtMs: i.activatedAt,
    acknowledgedAtMs: i.acknowledgedAt, closedAtMs: i.closedAt, lastEventAtMs: i.lastEventAt };
}
function transitionDto(record: DeepReadonly<StoredTransition>): SensorIncidentTransition {
  const t = record.transition;
  if (t.from !== null && t.from !== "Active" && t.from !== "Acknowledged")
    throw new AlarmPersistenceError("INVALID_STORAGE_DATA");
  return { source: "sensor-incident", id: record.id, incidentId: t.incidentId,
    fromStatus: t.from, status: t.to, incidentVersion: record.resultingVersion,
    atMs: t.at, reason: t.reason };
}
function notFound(): never { throw new AlarmPersistenceError("NOT_FOUND"); }

export class SensorIncidentService {
  constructor(private readonly options: SensorIncidentServiceOptions = {}) {}
  private async access(session: SensorIncidentSession) {
    const access = await session();
    if (!isSensorIncidentAccess(access))
      throw new SensorIncidentServiceError(401, "UNAUTHENTICATED", "A current verified session is required.");
    return access;
  }
  private context(access: SensorIncidentAccess, target: SensorIncidentTarget): RuleContext {
    return Object.freeze({ environment: access.actor.environment, poolScope: access.poolScope,
      deviceId: selector(target.deviceId), ruleKey: selector(target.ruleKey) });
  }
  private repository(authorize: IncidentActionAuthorizer = async () => null) {
    if (!this.options.repository)
      throw new SensorIncidentServiceError(503, "ALARM_STORAGE_NOT_CONFIGURED",
        "Sensor incident storage is not configured.");
    return this.options.repository(authorize);
  }
  private async scoped(session: SensorIncidentSession, target: SensorIncidentTarget) {
    const c = this.context(await this.access(session), target), repository = this.repository();
    // The full K-bound rule-state record is authoritative for alarm data scope.
    // Its existing device FK proves existence; a global pool_devices listing
    // alone cannot prove pool membership. Never invent a default rule/enrollment.
    const state = await repository.getRuleState(c);
    if (!state) notFound();
    return { c, repository, state };
  }
  async list(session: SensorIncidentSession, target: SensorIncidentTarget, page: PageRequest) {
    const { c, repository } = await this.scoped(session, target);
    const result = await repository.listIncidents(c, page);
    return { records: result.records.map(incidentDto), nextCursor: result.nextCursor };
  }
  async details(session: SensorIncidentSession, target: SensorIncidentTarget, id: string) {
    selector(id);
    const { c, repository, state } = await this.scoped(session, target);
    const latest = state.latestIncidentId === id;
    const record = latest ? state.latestIncident : await repository.getIncident(c, id);
    if (!record) notFound();
    return { incident: incidentDto(record), stateVersion: latest ? state.rowVersion : null };
  }
  async history(session: SensorIncidentSession, target: SensorIncidentTarget, id: string, page: PageRequest) {
    selector(id);
    const { c, repository } = await this.scoped(session, target);
    if (!await repository.getIncident(c, id)) notFound();
    const result = await repository.listTransitions(c, id, page);
    return { records: result.records.map(transitionDto), nextCursor: result.nextCursor };
  }
  async act(session: SensorIncidentSession, target: SensorIncidentTarget, id: string, input: SensorIncidentActionInput) {
    selector(id);
    const initial = await this.access(session), c = this.context(initial, target);
    let command: IncidentActionRequest;
    try {
      command = actionRequest({
        incidentId: id, action: input.action, reason: input.reason, idempotencyKey: input.idempotencyKey,
        expected: { state: { kind: "existing", rowVersion: input.expectedStateVersion },
          incidentVersion: input.expectedIncidentVersion },
      });
    } catch { badRequest(); }
    // Permission is checked before obtaining a store, and again by the repository
    // authorizer on every execution/replay. No pre-read/version check can defeat replay.
    const authorize: IncidentActionAuthorizer = async () => {
      const current = await this.access(session);
      if (current.actor.environment !== c.environment || current.poolScope !== c.poolScope ||
          current.actor.issuer !== initial.actor.issuer || current.actor.subject !== initial.actor.subject ||
          current.actor.internalUserId !== initial.actor.internalUserId ||
          current.actor.role !== initial.actor.role) return null;
      return this.options.authorizeAction &&
        await this.options.authorizeAction(current, c, command.action) === true ? current.actor : null;
    };
    if (!await authorize(c, command))
      throw new SensorIncidentServiceError(403, "ACCESS_DENIED", "Sensor incident action permission is not configured or was denied.");
    const repository = this.repository(authorize);
    const receipt = await repository.executeIncidentAction(c, command);
    return { receipt: transitionDto(receipt), idempotencyKey: receipt.idempotency!.key };
  }
}
/** Fixed messages only: never return SQL, arbitrary thrown messages or row values. */
export function sensorIncidentError(error: unknown): { status: number; body: { error: string; code: string } } {
  if (error instanceof SensorIncidentServiceError)
    return { status: error.status, body: { error: error.message, code: error.code } };
  if (error instanceof AlarmIncidentActionError) {
    const status = error.code === "ACTION_DENIED" ? 403 : error.code === "ACTION_AUTH_UNAVAILABLE" ? 503 : 409;
    return { status, body: { error: error.message, code: error.code } };
  }
  if (error instanceof AlarmPostgresUnavailable)
    return { status: 503, body: { error: error.message, code: error.code } };
  if (error instanceof AlarmPersistenceError) {
    const status = error.code === "NOT_FOUND" ? 404 : error.code === "VERSION_CONFLICT" ? 409 :
      ["SCOPE_MISMATCH", "APPROVAL_DENIED"].includes(error.code) ? 403 : 503;
    return { status, body: { error: error.message, code: error.code } };
  }
  return { status: 503, body: { error: "Sensor incident service is unavailable.", code: "ALARM_SERVICE_UNAVAILABLE" } };
}
