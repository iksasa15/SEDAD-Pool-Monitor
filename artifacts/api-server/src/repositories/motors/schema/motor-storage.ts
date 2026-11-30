/** Test-only schema catalogue. NOT exported by lib/db/src/schema/index.ts.
 * Fixture adds validation functions/triggers/roles; this is not a migration. */
import { sql } from "drizzle-orm";
import { pgTable, text, bigint, boolean, jsonb, primaryKey, foreignKey, unique, uniqueIndex, index, check } from "drizzle-orm/pg-core";
import { poolDevices } from "../../../../../../lib/db/src/schema/pool-devices";
import { users } from "../../../../../../lib/db/src/schema/users";
const scope = () => ({
  environment: text("environment").notNull(),
  poolScope: text("pool_scope").notNull(),
  safetyNetDeviceId: text("safety_net_device_id").notNull(),
});
const columns = <T extends { environment: any; poolScope: any; safetyNetDeviceId: any }>(t: T) =>
  [t.environment, t.poolScope, t.safetyNetDeviceId] as [T["environment"], T["poolScope"], T["safetyNetDeviceId"]];
export const motorControlStates = pgTable("motor_control_states", {
  ...scope(), rowVersion: bigint("row_version", { mode: "number" }).notNull().default(1),
  counter: bigint("counter", { mode: "number" }).notNull(), lastTick: bigint("last_tick", { mode: "number" }).notNull(),
  runtimeEpoch: text("runtime_epoch").notNull(), storageFenced: boolean("storage_fenced").notNull().default(true),
  executorIncarnation: text("executor_incarnation").notNull(),
  controllerJournal: jsonb("controller_journal"),
}, t => [
  primaryKey({ columns: columns(t) }),
  foreignKey({ columns: [t.safetyNetDeviceId], foreignColumns: [poolDevices.id] }).onDelete("restrict"),
  check("motor_state_scope", sql`sedad_motor_id(${t.environment}) AND sedad_motor_id(${t.poolScope})`),
  check("motor_state_counters", sql`${t.rowVersion} BETWEEN 1 AND 9007199254740991
    AND ${t.counter} BETWEEN 0 AND 9007199254740991 AND ${t.lastTick} BETWEEN 0 AND 9007199254740991`),
  check("motor_state_epoch", sql`sedad_motor_id(${t.runtimeEpoch})`),
  check("motor_state_incarnation", sql`${t.executorIncarnation} COLLATE "C" ~ '^[0-9a-f]{64}$'`),
]);
export const motorControlSessions = pgTable("motor_control_sessions", {
  ...scope(), sessionId: text("session_id").notNull(), piDeviceId: text("pi_device_id").notNull(),
  bootId: text("boot_id").notNull(), generation: text("generation").notNull(), active: boolean("active").notNull(),
  uartSequence: text("uart_sequence").notNull(), eventSequence: text("event_sequence").notNull(), payload: jsonb("payload").notNull(),
}, t => [
  primaryKey({ columns: [...columns(t), t.sessionId] }),
  foreignKey({ columns: columns(t), foreignColumns: columns(motorControlStates) }).onDelete("restrict"),
  foreignKey({ columns: [t.piDeviceId], foreignColumns: [poolDevices.id] }).onDelete("restrict"),
  unique("motor_session_fence").on(...columns(t), t.bootId, t.generation),
  unique("motor_session_identity").on(...columns(t), t.sessionId, t.piDeviceId, t.bootId, t.generation),
  uniqueIndex("motor_one_active_session").on(...columns(t)).where(sql`${t.active}`),
  check("motor_session_u64", sql`sedad_motor_u64(${t.generation})
    AND sedad_motor_u64(${t.uartSequence}) AND sedad_motor_u64(${t.eventSequence})`),
]);
export const motorCommands = pgTable("motor_commands", {
  ...scope(), commandId: text("command_id").notNull(), deliveryId: text("delivery_id").notNull(),
  sessionId: text("session_id").notNull(), piDeviceId: text("pi_device_id").notNull(),
  bootId: text("boot_id").notNull(), generation: text("generation").notNull(),
  actorUserId: text("actor_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  action: text("action").notNull(), status: text("status").notNull(),
  version: bigint("version", { mode: "number" }).notNull(), payload: jsonb("payload").notNull(),
  idempotencyKey: text("idempotency_key").notNull(), requestFingerprint: text("request_fingerprint").notNull(),
  creationReceipt: jsonb("creation_receipt").notNull(),
}, t => [
  primaryKey({ columns: [...columns(t), t.commandId] }),
  foreignKey({
    columns: [...columns(t), t.sessionId, t.piDeviceId, t.bootId, t.generation],
    foreignColumns: [...columns(motorControlSessions), motorControlSessions.sessionId,
      motorControlSessions.piDeviceId, motorControlSessions.bootId, motorControlSessions.generation],
  }).onDelete("restrict"),
  unique("motor_delivery").on(...columns(t), t.deliveryId),
  unique("motor_creation_key").on(...columns(t), t.actorUserId, t.idempotencyKey),
  unique("motor_command_identity").on(...columns(t), t.commandId, t.sessionId),
  uniqueIndex("motor_one_outstanding_movement").on(...columns(t)).where(
    sql`${t.action} IN ('RAISE','LOWER') AND ${t.status} IN ('PENDING','ACCEPTED','EXECUTING')`),
  index("motor_commands_listing").on(...columns(t), t.commandId),
  check("motor_command_payload", sql`sedad_motor_command(${t.payload})`),
]);
export const motorCommandEvents = pgTable("motor_command_events", {
  ...scope(), eventId: text("event_id").notNull(), ordinal: bigint("ordinal", { mode: "number" }).notNull(),
  commandId: text("command_id").notNull(), sessionId: text("session_id").notNull(),
  kind: text("kind").notNull(), payload: jsonb("payload").notNull(), deviceEventId: text("device_event_id"),
  deviceEventSequence: text("device_event_sequence"), deviceFingerprint: text("device_fingerprint"),
  deviceReceipt: jsonb("device_receipt"),
}, t => [
  primaryKey({ columns: [...columns(t), t.eventId] }),
  foreignKey({ columns: [...columns(t), t.commandId, t.sessionId],
    foreignColumns: [...columns(motorCommands), motorCommands.commandId, motorCommands.sessionId] }).onDelete("restrict"),
  unique("motor_event_ordinal").on(...columns(t), t.ordinal),
  uniqueIndex("motor_device_event_unique").on(...columns(t), t.deviceEventId).where(sql`${t.deviceEventId} IS NOT NULL`),
  uniqueIndex("motor_device_sequence_unique").on(...columns(t), t.sessionId, t.deviceEventSequence).where(sql`${t.deviceEventId} IS NOT NULL`),
  index("motor_command_history").on(...columns(t), t.commandId, t.ordinal),
]);
