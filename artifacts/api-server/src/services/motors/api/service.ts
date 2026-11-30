import type { SafetyNetCommand } from "@workspace/api-zod";
import type { AppPrincipal } from "../../../middleware/user-authorization";
import { LEGACY_POOL_SCOPE } from "../../../middleware/user-authorization";
import type { GrantIdentity } from "../../grant-identity";
import { SimulatedMotorCommandService } from "../simulated-backend/command-service";
import type {
  Association, Authorization, CreateIntent, MotorRepository, Permission, Scope, StoredCommand, Target,
} from "../simulated-backend/types";
import { immutable } from "../simulated-backend/types";
import type { SimulationLimits } from "../simulation/arbiter";
import { isId, SimulationError } from "../simulation/model";
import { isMotorApiAccess, type MotorApiAccess } from "./access";

export type MotorApiSession = () => Promise<MotorApiAccess | null>;
export class MotorApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
export interface MotorApiOptions {
  /** Explicit test-owned namespace, NEVER inferred from an operational pool. */
  readonly scope: Scope;
  readonly sessionEnvironment: "development";
  readonly associations: readonly Association[];
  readonly repository: MotorRepository;
  readonly limits: SimulationLimits;
  readonly commandTtlMs: number;
  readonly clock: () => number;
  /** Trusted current grant lookup, not a client assertion or actor snapshot. */
  readonly currentPrincipal: (identity: Readonly<GrantIdentity>) => Promise<AppPrincipal | null>;
  /** Current explicit pi_device_associations plus source-defined device types.
   * The repository separately holds its association/device locks during work. */
  readonly currentAssociations: (target: Target) => Promise<readonly Association[]>;
}
const flags = Object.freeze({ simulationOnly: true as const, physicalConfirmation: false as const });
function denied(): never {
  throw new MotorApiError(403, "ACCESS_DENIED", "This account cannot access this Safety Net or action.");
}
function unavailable(): never {
  throw new MotorApiError(503, "MOTOR_STORAGE_NOT_CONFIGURED", "Simulation-only motor storage is not configured.");
}
function dto(command: StoredCommand): SafetyNetCommand {
  const { outcome, deliveryId: _deliveryId, ...state } = command.state;
  // Do not expose historical actor snapshots, issuer/subject or delivery frames.
  return { ...state, ...flags, simulatedOutcome: outcome, version: command.version,
    safetyNetDeviceId: command.target.safetyNetDeviceId, piDeviceId: command.piDeviceId,
    sessionId: command.sessionId, bootId: command.bootId, generation: command.generation };
}

/** HTTP facade only. No environment reads, DB client creation, device transport,
 * session acquisition, monitoring, or default operational configuration. */
export class SafetyNetApiService {
  private readonly options?: MotorApiOptions;
  private readonly commands?: SimulatedMotorCommandService;
  constructor(options?: MotorApiOptions) {
    if (!options) return;
    if (options.sessionEnvironment !== "development" ||
        !/^synthetic(?:-[A-Za-z0-9_-]+)?$/.test(options.scope.environment) ||
        options.scope.poolScope !== LEGACY_POOL_SCOPE ||
        typeof options.currentPrincipal !== "function" || typeof options.currentAssociations !== "function")
      throw new Error("EXPLICIT_SYNTHETIC_COMPOSITION_REQUIRED");
    this.options = Object.freeze({ ...options, scope: immutable(options.scope),
      associations: immutable(options.associations) });
    const authorization: Authorization = { verify: async (context, target, permission) => {
      if (!isMotorApiAccess(context)) return null;
      try { await this.authorize(context, target, permission); }
      catch (error) {
        // Stage 2 deliberately distinguishes denied (null) from unavailable
        // (throw). Revocation while waiting for its lock must remain a denial.
        if (error instanceof MotorApiError && [403, 409].includes(error.status)) return null;
        throw error;
      }
      return { kind: "USER", id: context.principal.userId,
        environment: target.environment, poolScope: target.poolScope };
    } };
    this.commands = new SimulatedMotorCommandService({ ...this.options, authorization });
  }
  private async authorize(access: MotorApiAccess, target: Target, permission: Permission) {
    const o = this.options;
    if (!o) unavailable();
    if (access.identity.environment !== o.sessionEnvironment ||
        target.environment !== o.scope.environment || target.poolScope !== o.scope.poolScope ||
        access.principal.poolScope !== target.poolScope ||
        !["READ", "CREATE"].includes(permission.operation)) denied();
    const current = await o.currentPrincipal(access.identity);
    if (!current || current.userId !== access.principal.userId ||
        current.poolScope !== access.principal.poolScope || current.role !== access.principal.role ||
        !["Owner", "Admin", "Member"].includes(current.role) ||
        (permission.operation === "CREATE" && !["Owner", "Admin"].includes(current.role))) denied();
    // pool_devices has NO pool column. Only the explicit, scoped server-owned
    // enrollment may authorize a target; never infer membership from its type.
    const scoped = o.associations.filter(row => row.environment === target.environment &&
      row.poolScope === target.poolScope);
    const enrolled = scoped.filter(row => row.safetyNetDeviceId === target.safetyNetDeviceId);
    if (enrolled.length !== 1 ||
        scoped.filter(row => row.piDeviceId === enrolled[0].piDeviceId).length !== 1) denied();
    const links = await o.currentAssociations(target);
    if (links.length !== 1 || links[0].environment !== target.environment ||
        links[0].poolScope !== target.poolScope || links[0].safetyNetDeviceId !== target.safetyNetDeviceId ||
        links[0].piDeviceId !== enrolled[0].piDeviceId)
      throw new MotorApiError(409, "DEVICE_ASSOCIATIONS_REQUIRED", "A current explicit Pi and Safety Net association is required.");
  }
  private async context(session: MotorApiSession, deviceId: string, permission: Permission) {
    const access = await session();
    if (!isMotorApiAccess(access))
      throw new MotorApiError(401, "UNAUTHENTICATED", "A current verified session is required.");
    if (!isId(deviceId)) throw new MotorApiError(400, "BAD_REQUEST", "The motor request is invalid.");
    if (permission.operation === "CREATE" && !["Owner", "Admin"].includes(access.principal.role)) denied();
    if (!this.options || !this.commands) unavailable();
    const target = { ...this.options.scope, safetyNetDeviceId: deviceId };
    await this.authorize(access, target, permission);
    // Stage 2 rechecks authorization and associations INSIDE its rule/device
    // transaction lock, before receipt lookup. The context cannot change actors.
    return { access, commands: this.commands };
  }
  async create(session: MotorApiSession, deviceId: string, input: CreateIntent) {
    const c = await this.context(session, deviceId, { operation: "CREATE", action: input.action });
    const result = await c.commands.create(c.access, deviceId, input);
    return { ...flags, receipt: dto(result.receipt.command), replayed: result.replayed };
  }
  async list(session: MotorApiSession, deviceId: string) {
    const c = await this.context(session, deviceId, { operation: "READ" });
    const result = await c.commands.list(c.access, deviceId);
    return { ...flags, commands: result.commands.map(dto), control: result.control };
  }
  async status(session: MotorApiSession, deviceId: string) {
    const c = await this.context(session, deviceId, { operation: "READ" });
    const result = await c.commands.list(c.access, deviceId);
    return { ...flags, control: result.control };
  }
  async get(session: MotorApiSession, deviceId: string, commandId: string) {
    const c = await this.context(session, deviceId, { operation: "READ" });
    const result = await c.commands.get(c.access, deviceId, commandId);
    return { ...flags, command: dto(result.command), control: result.control };
  }
  async history(session: MotorApiSession, deviceId: string, commandId: string) {
    const c = await this.context(session, deviceId, { operation: "READ" });
    return { ...flags, ...await c.commands.history(c.access, deviceId, commandId) };
  }
}

/** Fixed public messages/codes only: never leak driver SQL, credentials or rows. */
export function motorApiError(error: unknown): { status: number; body: { error: string; code: string } } {
  if (error instanceof MotorApiError)
    return { status: error.status, body: { error: error.message, code: error.code } };
  const code = error instanceof SimulationError ? error.code : "";
  if (code === "ACCESS_DENIED" || code === "DEVICE_ACCESS_DENIED")
    return { status: 403, body: { error: "Safety Net access was denied.", code } };
  if (code === "COMMAND_NOT_FOUND")
    return { status: 404, body: { error: "The scoped command was not found.", code } };
  if (["INVALID_INPUT", "INVALID_INTENT", "INVALID_STOP_CONTEXT", "INVALID_CONTROL_CONTEXT",
    "INVALID_COMMAND_ID", "INVALID_DEVICE", "INVALID_COUNTER", "INVALID_FRAME"].includes(code))
    return { status: 400, body: { error: "The motor request is invalid.", code } };
  if (["IDEMPOTENCY_CONFLICT", "MOVEMENT_BUSY", "BLE_OWNS_CONTROL", "ASSOCIATION_MISSING",
    "ASSOCIATION_AMBIGUOUS", "ASSOCIATION_CHANGED", "CONTROL_REACQUISITION_REQUIRED",
    "CONTROL_NOT_READY", "STALE_CONTROL_CONTEXT"].includes(code))
    return { status: 409, body: { error: "The simulated command conflicts with current control state.", code } };
  return { status: 503, body: { error: "The simulated motor service is unavailable.", code:
    ["AUTH_UNAVAILABLE", "STORAGE_UNAVAILABLE", "COMMIT_OUTCOME_UNKNOWN", "CLOCK_UNAVAILABLE",
      "EXECUTOR_NOT_AVAILABLE", "STORAGE_FENCED"].includes(code) ? code : "MOTOR_SERVICE_UNAVAILABLE" } };
}
