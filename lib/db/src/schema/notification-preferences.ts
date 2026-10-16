import { boolean, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./users";

export const notificationPreferences = pgTable("notification_preferences", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  emergencyAlerts: boolean("emergency_alerts").notNull().default(true),
  safetyNetUpdates: boolean("safety_net_updates").notNull().default(true),
  waterConditionAlerts: boolean("water_condition_alerts").notNull().default(true),
  updatedAt: timestamp("updated_at", {
    mode: "date",
    withTimezone: true,
  })
    .notNull()
    .defaultNow(),
});
