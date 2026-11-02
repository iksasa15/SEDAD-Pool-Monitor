import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./users";

// No automatic grants or ownership migration. This explicit bridge authorizes
// access to the existing single-pool dataset, not arbitrary future pools.
export const userAccessGrants = pgTable("user_access_grants", {
  clerkSubject: text("clerk_subject").primaryKey(),
  userId: text("user_id").notNull().unique().references(() => users.id),
  poolScope: text("pool_scope").notNull(),
  approvedAt: timestamp("approved_at", { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}, (table) => [
  check("user_access_grants_pool_scope_check", sql`${table.poolScope} = 'sedad-existing-pool'`),
]);
