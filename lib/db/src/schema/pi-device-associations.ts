import { sql } from "drizzle-orm";
import { check, pgTable, text } from "drizzle-orm/pg-core";
import { poolDevices } from "./pool-devices";

// Explicit operator-approved links only. Never seed or infer these from type/name.
// A missing row means unassigned and sensor ingestion must fail closed.
export const piDeviceAssociations = pgTable("pi_device_associations", {
  piDeviceId: text("pi_device_id").primaryKey().references(() => poolDevices.id),
  cameraDeviceId: text("camera_device_id").notNull().unique().references(() => poolDevices.id),
  safetyNetDeviceId: text("safety_net_device_id").notNull().unique().references(() => poolDevices.id),
}, (table) => [
  check("pi_device_associations_distinct_devices",
    sql`${table.piDeviceId} <> ${table.cameraDeviceId}
      AND ${table.piDeviceId} <> ${table.safetyNetDeviceId}
      AND ${table.cameraDeviceId} <> ${table.safetyNetDeviceId}`),
]);
