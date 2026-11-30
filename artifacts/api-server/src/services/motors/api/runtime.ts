import pg from "pg";
import { randomUUID } from "node:crypto";
import { lstat, realpath, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { LEGACY_POOL_SCOPE } from "../../../middleware/user-authorization";
import { PostgresMotorRepository } from "../../../repositories/motors/postgres-motor-repository";
import { validateOptions, type MotorPostgresOptions } from "../../../repositories/motors/motor-postgres-options";
import { lookupPrincipal } from "../../principal-lookup";
import { issuerFromKey } from "../../grant-identity";
import { MotorSimulation, type SimulationLimits } from "../simulation/arbiter";
import { exactObject, isId, isTick, requireSafe, SimulationError } from "../simulation/model";
import type { Association } from "../simulated-backend/types";
import { SafetyNetApiService } from "./service";
import type { MotorRuntime } from "./runtime-slot";

export interface MotorRuntimeConfiguration {
  readonly mode?: string;
  readonly configurationFile?: string;
  readonly nodeEnvironment?: string;
  readonly deployed?: boolean;
  readonly publishableKey?: string;
}
async function owned(path: string, directory: boolean) {
  const info = await lstat(path);
  requireSafe((directory ? info.isDirectory() : info.isFile()) &&
    info.uid === process.getuid?.() && (info.mode & 0o077) === 0 &&
    await realpath(path) === path, "PRIVATE_SIMULATION_CONFIGURATION_REQUIRED");
  if (!directory) requireSafe(info.size > 0 && info.size <= 65536, "INVALID_SIMULATION_CONFIGURATION");
}
async function json(path: string) {
  await owned(path, false);
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch { throw new SimulationError("INVALID_SIMULATION_CONFIGURATION"); }
}

/** Opt-in composition only. NO database URL, PG* configuration, operational pool,
 * fixture/migration execution, seed/approval writes, sessions or hardware I/O.
 * The operator must already have provisioned the private disposable fixture. */
export async function createMotorSimulationRuntime(configuration: MotorRuntimeConfiguration):
Promise<(MotorRuntime & { readonly repository: PostgresMotorRepository }) | null> {
  if (configuration.mode === undefined && configuration.configurationFile === undefined) return null;
  requireSafe(configuration.mode === "private-postgres" &&
    ["development", "test"].includes(configuration.nodeEnvironment ?? "") &&
    configuration.deployed !== true, "SIMULATION_RUNTIME_FORBIDDEN");
  requireSafe(configuration.publishableKey?.startsWith("pk_test_") &&
    issuerFromKey(configuration.publishableKey) !== null, "DEVELOPMENT_CLERK_REQUIRED");
  const publishableKey = configuration.publishableKey;
  const path = configuration.configurationFile;
  requireSafe(typeof path === "string" &&
    /^\/tmp\/sedad-motor-repo-[A-Za-z0-9_-]+\/runtime\.json$/.test(path), "PRIVATE_SIMULATION_CONFIGURATION_REQUIRED");
  const root = dirname(path);
  await owned(root, true);
  await owned(join(root, "socket"), true);
  const target = await json(join(root, "target.json"));
  exactObject(target, ["marker", "root", "host", "port", "user", "database", "token"]);
  requireSafe(target.marker === "sedad-motor-private-v1" && target.root === root &&
    target.host === join(root, "socket") && target.port === 5432 &&
    target.database === "sedad_motor_disposable" && typeof target.token === "string" &&
    /^[a-f0-9]{32}$/.test(target.token), "PRIVATE_SIMULATION_CONFIGURATION_REQUIRED");
  const config = await json(path);
  exactObject(config, ["version", "environment", "associations", "simulationLimits", "commandTtlMs", "storageLimits"]);
  requireSafe(config.version === 1 && typeof config.environment === "string" &&
    /^synthetic(?:-[A-Za-z0-9_-]+)?$/.test(config.environment), "INVALID_SIMULATION_CONFIGURATION");
  requireSafe(Array.isArray(config.associations) && config.associations.length > 0 &&
    config.associations.length <= 32, "INVALID_SIMULATION_CONFIGURATION");
  const scope = Object.freeze({ environment: config.environment, poolScope: LEGACY_POOL_SCOPE });
  const associations: Association[] = config.associations.map((row: unknown) => {
    exactObject(row, ["safetyNetDeviceId", "piDeviceId"]);
    requireSafe(isId(row.safetyNetDeviceId) && isId(row.piDeviceId) &&
      row.safetyNetDeviceId !== row.piDeviceId, "INVALID_SIMULATION_CONFIGURATION");
    return { ...scope, safetyNetDeviceId: row.safetyNetDeviceId, piDeviceId: row.piDeviceId };
  });
  requireSafe(new Set(associations.map(a => a.safetyNetDeviceId)).size === associations.length &&
    new Set(associations.map(a => a.piDeviceId)).size === associations.length, "INVALID_SIMULATION_CONFIGURATION");
  // Reuse the pure controller's complete validation without starting a session.
  const simulationLimits = config.simulationLimits as SimulationLimits;
  const simulation = new MotorSimulation(() => 0, "runtime-validation", simulationLimits);
  void simulation;
  requireSafe(isTick(config.commandTtlMs) && config.commandTtlMs > 0 &&
    config.commandTtlMs <= simulationLimits.grantMs, "INVALID_SIMULATION_CONFIGURATION");
  const options = validateOptions({
    simulationOnly: true, scope, runtimeEpoch: randomUUID(), isolationToken: target.token,
    limits: config.storageLimits as MotorPostgresOptions["limits"],
  });
  // Every connection parameter is explicit. In particular no inherited
  // connectionString/host/user/password/SSL/PGOPTIONS may redirect this pool.
  const pool = new pg.Pool({
    host: target.host, port: 5432, database: "sedad_motor_disposable", user: "sedad_motor_writer",
    password: () => "", ssl: false, options: "-c search_path=pg_catalog,public,pg_temp",
    application_name: "sedad-private-motor-simulation", fallback_application_name: "sedad-private-motor-simulation",
    connectionTimeoutMillis: options.limits.connectMs, statement_timeout: options.limits.statementMs,
    idle_in_transaction_session_timeout: options.limits.idleMs, max: 8,
  });
  const repository = new PostgresMotorRepository(pool, options);
  let closing: Promise<void> | null = null;
  const close = () => closing ??= (async () => {
    try { await repository.close(); } finally { await pool.end(); }
  })();
  pool.on("error", () => { void close().catch(() => {}); });
  try {
    await repository.start(); // Existing database/socket/TCP/marker/lease guards.
    // No wall-clock age inference across restart: preserve tick ordering;
    // Stage 4 startup fencing invalidates prior execution eligibility.
    const prior = await pool.query(`SELECT max(last_tick)::text AS tick FROM motor_control_states
      WHERE environment=$1 AND pool_scope=$2`, [scope.environment, scope.poolScope]);
    const tick = BigInt(prior.rows[0]?.tick ?? "0");
    requireSafe(tick >= 0n && tick < BigInt(Number.MAX_SAFE_INTEGER - simulationLimits.sessionMs - 1),
      "CLOCK_UNAVAILABLE");
    const origin = Number(tick) + 1, started = performance.now();
    const principal = (identity: Parameters<MotorRuntime["findPrincipal"]>[0]) => {
      requireSafe(!closing, "EXECUTOR_NOT_AVAILABLE");
      return lookupPrincipal(pool, identity, publishableKey, false);
    };
    const service = new SafetyNetApiService({
      scope, sessionEnvironment: "development", associations, repository,
      limits: simulationLimits, commandTtlMs: config.commandTtlMs,
      clock: () => origin + Math.floor(performance.now() - started),
      currentPrincipal: principal,
      currentAssociations: async t => {
        const found = await pool.query(`SELECT a.pi_device_id FROM pi_device_associations a
          JOIN pool_devices p ON p.id=a.pi_device_id AND p.type='Raspberry Pi'
          JOIN pool_devices n ON n.id=a.safety_net_device_id AND n.type='Safety Net'
          JOIN pool_devices c ON c.id=a.camera_device_id AND c.type='Camera'
          WHERE a.safety_net_device_id=$1`, [t.safetyNetDeviceId]);
        return found.rows.map(row => ({ ...t, piDeviceId: row.pi_device_id }));
      },
    });
    return Object.freeze({ repository, service, close, findPrincipal: principal });
  } catch (error) { await close(); throw error; }
}
