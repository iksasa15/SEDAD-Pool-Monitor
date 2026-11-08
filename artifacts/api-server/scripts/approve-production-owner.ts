/**
 * Operator-only executable, NEVER imported by startup/login or exposed as HTTP.
 * Build: pnpm --filter @workspace/api-server run build
 * Run INSIDE the production environment only. Default is read-only dry run.
 */
import { readFileSync, statSync } from "node:fs";
import { clerkClient } from "@clerk/express";
import { pool } from "@workspace/db";
import { issuerFromKey } from "../src/services/grant-identity";

async function main() {
  const args = process.argv.slice(2);
  if (process.env.NODE_ENV !== "production" || !process.env.CLERK_SECRET_KEY?.startsWith("sk_live_") ||
      !process.env.CLERK_PUBLISHABLE_KEY?.startsWith("pk_live_")) {
    throw new Error("Production-only operator procedure; no grant was created.");
  }
  const file = args[args.indexOf("--approval-file") + 1];
  if (!args.includes("--approval-file") || !file || (statSync(file).mode & 0o077) ||
      statSync(file).size > 4096) throw new Error("Use a private, owner-readable approval file (chmod 600), maximum 4096 bytes.");
  const approval = JSON.parse(readFileSync(file, "utf8"));
  const issuer = issuerFromKey(process.env.CLERK_PUBLISHABLE_KEY);
  if (approval.environment !== "production" || approval.issuer !== issuer ||
      !/^user_[A-Za-z0-9]+$/.test(approval.clerkSubject ?? "") ||
      !/^[A-Za-z0-9_-]{1,100}$/.test(approval.existingOwnerId ?? "") ||
      typeof approval.approvalReference !== "string" || !/^[A-Za-z0-9 _.-]{8,160}$/.test(approval.approvalReference) ||
      !Number.isFinite(Date.parse(approval.expiresAt)) || Date.parse(approval.expiresAt) <= Date.now() ||
      Date.parse(approval.expiresAt) > Date.now() + 24 * 60 * 60 * 1000 ||
      approval.ownerExplicitlyApproved !== true) throw new Error("Approval is missing, expired or does not match this production issuer.");
  // Resolve only the exact operator-approved subject. Email is NOT a lookup key.
  const account = await clerkClient.users.getUser(approval.clerkSubject);
  if (account.id !== approval.clerkSubject || !account.emailAddresses.some(a => a.verification?.status === "verified")) {
    throw new Error("The exact approved account must have a verified email in production Clerk.");
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout='5s'");
    const owner = await client.query("SELECT id FROM users WHERE id=$1 AND role='Owner' FOR SHARE", [approval.existingOwnerId]);
    if (owner.rowCount !== 1) throw new Error("Existing Owner profile not found.");
    const conflicts = await client.query(`SELECT clerk_subject FROM scoped_access_grants
      WHERE environment='production' AND issuer=$1 AND (user_id=$2 OR clerk_subject=$3) FOR UPDATE`,
      [issuer, approval.existingOwnerId, approval.clerkSubject]);
    if (conflicts.rowCount) throw new Error("An existing grant or revocation conflicts. Nothing will be replaced or reactivated.");
    if (args.includes("--apply") && args.includes("--confirm-explicit-owner-approval")) {
      await client.query(`INSERT INTO scoped_access_grants
        (environment,issuer,clerk_subject,user_id,pool_scope,approval_reference)
        VALUES ('production',$1,$2,$3,'sedad-existing-pool',$4)`,
        [issuer, approval.clerkSubject, approval.existingOwnerId, approval.approvalReference]);
      await client.query("COMMIT");
      console.log("One explicitly approved production grant created; existing records and development grants preserved.");
    } else {
      await client.query("ROLLBACK");
      console.log("Production approval checks passed. Read-only dry run; no grant created.");
    }
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}
main().catch(() => {
  console.error("Approval refused or unavailable. Check private approval file, exact production identity, verification, Owner profile and conflicts. No secrets are logged.");
  process.exitCode = 1;
}).finally(() => pool.end());
