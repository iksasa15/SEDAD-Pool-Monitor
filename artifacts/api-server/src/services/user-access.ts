import { pool } from "@workspace/db";
import type { AppPrincipal } from "../middleware/user-authorization";
import type { GrantIdentity } from "./grant-identity";
import { lookupPrincipal } from "./principal-lookup";

export async function findPrincipal(identity: GrantIdentity): Promise<AppPrincipal | null> {
  return lookupPrincipal(pool, identity, process.env.CLERK_PUBLISHABLE_KEY, process.env.NODE_ENV === "production");
}
