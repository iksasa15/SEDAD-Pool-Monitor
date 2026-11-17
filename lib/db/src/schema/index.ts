// Export your models here. Add one export per file
// export * from "./posts";
//
// Each model/table should ideally be split into different files.
// Each model/table should define a Drizzle table, insert schema, and types:
//
//   import { pgTable, text, serial } from "drizzle-orm/pg-core";
//   import { createInsertSchema } from "drizzle-zod";
//   import { z } from "zod/v4";
//
//   export const postsTable = pgTable("posts", {
//     id: serial("id").primaryKey(),
//     title: text("title").notNull(),
//   });
//
//   export const insertPostSchema = createInsertSchema(postsTable).omit({ id: true });
//   export type InsertPost = z.infer<typeof insertPostSchema>;
//   export type Post = typeof postsTable.$inferSelect;

export * from "./app-seed-markers";
export * from "./emergency-contacts";
export * from "./family-members";
export * from "./notification-preferences";
export * from "./pool-alerts";
export * from "./pool-devices";
export * from "./esp32-telemetry";
export * from "./pi-device-associations";
export * from "./pool-sensor-readings";
export * from "./safety-net-activity";
export * from "./users";
export * from "./user-access-grants";
export * from "./scoped-access-grants";