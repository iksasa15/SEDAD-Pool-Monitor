import { exactObject, isId, isTick, requireSafe } from "../../services/motors/simulation/model";
import type { Scope } from "../../services/motors/simulated-backend/types";

export interface MotorSqlClient {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, any>[]; rowCount: number | null }>;
  release(destroy?: boolean): void;
  on(event: "error", listener: (error: unknown) => void): unknown;
  removeListener(event: "error", listener: (error: unknown) => void): unknown;
  end(): Promise<void>;
}
export interface MotorSqlPool { connect(): Promise<MotorSqlClient> }
export type MotorPostgresOptions = Readonly<{
  simulationOnly: true;
  scope: Scope;
  runtimeEpoch: string;
  isolationToken: string;
  limits: Readonly<{
    connectMs: number; lockMs: number; statementMs: number; idleMs: number;
    operationMs: number; maxRows: number; maxJournalSteps: number; maxJsonBytes: number;
  }>;
}>;
export function validateOptions(value: MotorPostgresOptions): MotorPostgresOptions {
  exactObject(value, ["simulationOnly", "scope", "runtimeEpoch", "isolationToken", "limits"]);
  exactObject(value.scope, ["environment", "poolScope"]);
  requireSafe(value.simulationOnly === true && isId(value.runtimeEpoch) &&
    isId(value.isolationToken) && isId(value.scope.poolScope) &&
    /^synthetic(?:-[A-Za-z0-9_-]+)?$/.test(value.scope.environment), "SIMULATION_ONLY_REQUIRED");
  exactObject(value.limits, ["connectMs", "lockMs", "statementMs", "idleMs",
    "operationMs", "maxRows", "maxJournalSteps", "maxJsonBytes"]);
  requireSafe(Object.values(value.limits).every(x => isTick(x) && x > 0), "INVALID_LIMITS");
  const l = value.limits;
  requireSafe(l.lockMs <= l.statementMs && l.statementMs <= l.operationMs &&
    l.idleMs <= l.operationMs && l.operationMs <= 60_000 && l.connectMs <= 60_000 &&
    l.maxRows <= 10_000 && l.maxJournalSteps <= 10_000 &&
    l.maxJsonBytes <= 8_388_608, "INVALID_LIMITS");
  return Object.freeze({ ...value, scope: Object.freeze({ ...value.scope }), limits: Object.freeze({ ...l }) });
}
