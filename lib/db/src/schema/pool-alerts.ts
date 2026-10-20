import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const poolAlerts = pgTable("pool_alerts", {
  id: text("id").primaryKey(),
  alertType: text("alert_type").notNull(),
  occurredAt: timestamp("occurred_at", {
    mode: "date",
    withTimezone: true,
  }).notNull(),
  riskScore: integer("risk_score").notNull(),
  status: text("status").notNull(),
  responder: text("responder"),
  safetyNetStatus: text("safety_net_status"),
  category: text("category").notNull(),
});

export type PoolAlertRow = typeof poolAlerts.$inferSelect;
export type NewPoolAlert = typeof poolAlerts.$inferInsert;
