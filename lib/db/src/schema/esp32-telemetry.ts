import {
  doublePrecision,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { poolDevices } from "./pool-devices";

export const esp32Telemetry = pgTable("esp32_telemetry", {
  id: text("id").primaryKey(),

  deviceId: text("device_id")
    .notNull()
    .references(() => poolDevices.id),

  recordedAt: timestamp("recorded_at", {
    mode: "date",
    withTimezone: true,
  })
    .notNull()
    .defaultNow(),

  temperature: doublePrecision("temperature").notNull(),
  tds: doublePrecision("tds").notNull(),
  voltage: doublePrecision("voltage").notNull(),

  distance: doublePrecision("distance"),
  waterDepth: doublePrecision("water_depth"),

  aiStatus: text("ai_status").notNull(),
  netStatus: text("net_status").notNull(),
  temperatureStatus: text("temperature_status").notNull(),
  tdsStatus: text("tds_status").notNull(),
  distanceStatus: text("distance_status").notNull(),
});