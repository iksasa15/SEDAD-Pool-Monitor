/**
 * Explicit operator-only ownership bridge. Never called by app startup/login.
 * Run with pnpm --filter @workspace/api-server exec tsx scripts/link-owner.ts
 * --existing-user-id ID --clerk-user-id ID --verified-email EMAIL
 * --confirm-existing-pool-owner [--apply]
 */
import { clerkClient } from "@clerk/express";
import { pool } from "@workspace/db";
import { LEGACY_POOL_SCOPE } from "../src/middleware/user-authorization";

async function main() {
  if (process.env.NODE_ENV === "production" || !process.env.CLERK_SECRET_KEY?.startsWith("sk_test_")) {
    throw new Error("Legacy owner linking is development-only. Use the separate explicit production approval procedure.");
  }
  const args = process.argv.slice(2);
  const value = (key: string) => args[args.indexOf(key) + 1];
  const existingId = args.includes("--existing-user-id") ? value("--existing-user-id") : "";
  const subject = args.includes("--clerk-user-id") ? value("--clerk-user-id") : "";
  const email = args.includes("--verified-email") ? value("--verified-email").trim().toLowerCase() : "";
  if (!existingId || !subject?.startsWith("user_") || !email ||
      !args.includes("--confirm-existing-pool-owner")) {
    throw new Error("Provide the existing profile ID, Clerk user ID, verified email, and explicit ownership confirmation. Nothing was linked.");
  }
  const account = await clerkClient.users.getUser(subject);
  const verified = account.emailAddresses.some((address) =>
    address.emailAddress.toLowerCase() === email && address.verification?.status === "verified");
  if (!verified) throw new Error("The supplied email is not verified on this Clerk account.");
  const current = await pool.query("SELECT id, role FROM users WHERE id = $1", [existingId]);
  if (current.rows[0]?.role !== "Owner") throw new Error("The selected existing profile is not an Owner.");
  if (!args.includes("--apply")) {
    console.log("Verified account and existing Owner profile. Dry run only; add --apply after confirming ownership. No existing profile fields will change.");
    return;
  }
  // No upsert: never silently overwrite/reassign another grant or revive one.
  await pool.query(
    "INSERT INTO user_access_grants(clerk_subject,user_id,pool_scope) VALUES($1,$2,$3)",
    [subject, existingId, LEGACY_POOL_SCOPE],
  );
  console.log("Explicit owner access link created. Existing pool/profile records were preserved.");
}
main().catch(() => {
  console.error("Owner linking did not complete. Check required arguments, verified account, Owner role, and any existing link. No credentials are logged.");
  process.exitCode = 1;
}).finally(() => pool.end());
