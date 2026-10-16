import {
  doublePrecision,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { poolDevices } from "./pool-devices";

export const poolSensorReadings = pgTable("pool_sensor_readings", {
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
  salinity: text("salinity").notNull(),
  depth: doublePrecision("depth").notNull(),
  cameraStatus: text("camera_status").notNull(),
  safetyNetStatus: text("safety_net_status").notNull(),
});
