import { sql } from "drizzle-orm";
import { check, pgTable, primaryKey, text, timestamp, unique } from "drizzle-orm/pg-core";
import { users } from "./users";

// Empty until an explicit operator approval. Legacy grants remain untouched.
export const scopedAccessGrants = pgTable("scoped_access_grants", {
  environment: text("environment").notNull(),
  issuer: text("issuer").notNull(),
  clerkSubject: text("clerk_subject").notNull(),
  userId: text("user_id").notNull().references(() => users.id),
  poolScope: text("pool_scope").notNull(),
  approvalReference: text("approval_reference").notNull(),
  approvedAt: timestamp("approved_at", { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}, table => [
  primaryKey({ columns: [table.environment, table.issuer, table.clerkSubject] }),
  unique("scoped_access_grants_environment_issuer_user_unique").on(table.environment, table.issuer, table.userId),
  check("scoped_access_grants_environment_check", sql`${table.environment} IN ('development','production')`),
  check("scoped_access_grants_pool_check", sql`${table.poolScope} = 'sedad-existing-pool'`),
]);
