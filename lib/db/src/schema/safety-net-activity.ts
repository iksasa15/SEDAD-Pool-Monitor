import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

// Snapshot identifiers/names deliberately survive later user or device edits.
export const safetyNetActivity = pgTable("safety_net_activity", {
  id: text("id").primaryKey(),
  deviceId: text("device_id").notNull(),
  occurredAt: timestamp("occurred_at", { withTimezone: true, mode: "date" })
    .notNull()
    .defaultNow(),
  status: text("status", { enum: ["Raised", "Lowered"] }).notNull(),
  responderId: text("responder_id").notNull(),
  responder: text("responder").notNull(),
  category: text("category", { enum: ["Safety Net"] }).notNull(),
}, (table) => [
  index("safety_net_activity_occurred_at_idx").on(table.occurredAt),
]);

export const insertSafetyNetActivitySchema = createInsertSchema(safetyNetActivity)
  .omit({ id: true, occurredAt: true });
export type NewSafetyNetActivity = z.infer<typeof insertSafetyNetActivitySchema>;
export type SafetyNetActivityRow = typeof safetyNetActivity.$inferSelect;
