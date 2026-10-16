import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const appSeedMarkers = pgTable("app_seed_markers", {
  id: text("id").primaryKey(),
  createdAt: timestamp("created_at", {
    mode: "date",
    withTimezone: true,
  })
    .notNull()
    .defaultNow(),
});
