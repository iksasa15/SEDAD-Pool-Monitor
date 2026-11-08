# Pre-publication hardening — not a deployment instruction

Nothing here publishes the app, changes visibility, or approves an account.

## Access and data

- User requests require Clerk session verification, an exact trusted issuer and
  environment, an approved existing-profile link, and the existing role policy.
- `scoped_access_grants` is additive. Existing users, legacy development grants,
  device IDs, and `pi_device_associations` are retained. No production grants are
  populated by a migration, startup, login, or email match.
- Legacy grants remain a development-only compatibility path, bound to the
  configured development Clerk issuer. A revoked scoped grant cannot fall back
  to a legacy grant. Production never queries the legacy table.
- Device ingestion remains independently authenticated with the device token.
  Its credential-bound Pi must have an explicit association; only that Pi and
  its assigned Camera and Safety Net may be updated, transactionally.
- This is still one legacy pool, not a multi-pool tenancy implementation.

The development patch is `lib/db/drizzle/0002_scoped_access_grants.sql`.
It adds an empty table, not access grants. Do not run historical SQL files as a
production startup command. Publishing should manage the production schema from
`lib/db/src/schema`; inspect the proposed schema diff before approving it.

## Explicit production Owner approval — operator only

The compiled operator command is `artifacts/api-server/dist/approve-production-owner.mjs`.
It is built with the API, never imported by startup, and has no HTTP endpoint.

After a separately authorized future publication:

1. Confirm the production database contains the intended existing Owner ID and
   preserved device associations. Do not create a replacement Owner.
2. Have the owner create/verify a **production** Clerk account. Independently
   identify its exact Clerk subject and issuer. A development subject, a
   matching email, or the first signup is not approval.
3. Obtain explicit owner approval for linking that exact production subject to
   that exact existing Owner ID. Resolve any ambiguous identity first.
4. In an authorized production operator environment, create a private `0600`
   approval JSON file with these keys:

   ```json
   {
     "environment": "production",
     "issuer": "EXACT_ISSUER_FROM_MANAGED_PRODUCTION_CONFIGURATION",
     "clerkSubject": "EXACT_APPROVED_PRODUCTION_SUBJECT",
     "existingOwnerId": "EXACT_EXISTING_OWNER_ID",
     "approvalReference": "Explicit owner approval reference",
     "expiresAt": "UTC_ISO_TIMESTAMP_LESS_THAN_24_HOURS_AHEAD",
     "ownerExplicitlyApproved": true
   }
   ```

   These are placeholders, not an approval file. Keep the real file out of Git,
   build inputs, download packages, logs, and the app's UI.
5. Run read-only validation first:

   ```sh
   node artifacts/api-server/dist/approve-production-owner.mjs --approval-file /private/path/approval.json
   ```

6. Only after checking the exact identities and explicit approval, use:

   ```sh
   node artifacts/api-server/dist/approve-production-owner.mjs \
     --approval-file /private/path/approval.json \
     --apply --confirm-explicit-owner-approval
   ```

The command requires production mode and managed live Clerk credentials, fetches
only the exact subject from production Clerk, requires verified email, locks the
existing Owner row, and refuses conflicting or revoked links. It does not search
or approve by email. Dry run rolls back. Applying inserts one scoped grant; it
does not update legacy grants, profiles, devices, or associations. Remove the
private approval file after use.

**Execution blocker:** production operator execution has not been provisioned or
verified. Use only supported production tooling with the production environment.
If there is no supported one-off command facility, ask Replit Support for that
operator execution path before cutover. Do not work around it with a public
approval route, development credentials, or copied production secrets.

## Build and request safeguards

- Expo production builds require an explicit public HTTPS domain, a managed live
  publishable key, and managed `/api/__clerk` configuration. Development URLs,
  test keys, stale Expo key overrides, and missing production config fail closed.
- Each build owns a fresh Metro process on an allocated port and isolated temp
  cache. It checks Metro's status payload, not just HTTP 200. It never reuses or
  clears the development preview's Metro process/cache.
- API production startup requires managed live Clerk keys. Request hosts,
  forwarded hosts/protocol, and browser origins must match configured production
  HTTPS origins. Only the lightweight GET health probe is exempt from the host
  check; health does not expose or query records.
- Per-process fixed-window limits: 1,200 requests/minute per socket peer overall,
  300/minute per socket peer for the Clerk proxy, 180/minute per user session
  subject, and 180/minute per socket peer for ingestion. Responses include HTTP
  429 and Retry-After. Untrusted X-Forwarded-For is not a limiter identity.
- Limiters hold at most 10,000 keys each. A full store fails closed until expiry.
  **Use one API replica for the demo.** Multiple replicas need a shared limiter
  before claiming deployment-wide quotas. Platform proxies may aggregate socket
  peers; validate effective traffic and tune conservatively at launch.
- Clerk proxy has a fixed upstream, 1 MiB request limit, 8 MiB response limit,
  socket timeouts and a 15-second absolute deadline. Failures return safe errors,
  never proxy secrets or unbounded upstream bodies.
- Production reads cannot seed mock users, members, contacts, devices, readings
  or alerts. Existing mock records remain preserved; explicitly labeled mobile
  monitoring fallback remains available for non-auth API outages. Authentication
  failures are not treated as mock success.
- The design-only sandbox and pre-existing native build output are excluded
  from deployment input; only API/Expo production services are used. A new native
  build generates its own deployment output. The development sandbox is retained.
- Two-step verification is labeled as a demo preference, not enforced account
  MFA. Actual MFA must be configured/verified with managed Clerk separately.

## Required actual-production-URL validation

Do not fill these with a development URL or invent a published hostname.

1. Confirm the actual public canonical hostname and supported aliases, managed
   live Clerk issuer/key, proxy URL, and production database configuration.
   The URL is not available yet; no access/visibility settings were changed.
2. Review the production schema plan and a private verified backup/cutover plan.
   Preserve every record ID, legacy grant and Pi association. Check counts and
   checksums before/after the separately approved operational-data transfer.
   Disable all automatic demo-data writes (already enforced in application code).
3. Validate first signup/login/logout over the real HTTPS Clerk proxy in a web
   browser and Expo Go on iOS/Android. An unapproved production identity must see
   access pending, even if its email matches an existing profile. Verify native
   token issuer/authorized party; development grants must yield no access.
4. Follow the exact explicit Owner approval procedure, then verify authorized
   reads/writes, rejected cross-profile operations, session cache clearing and
   revocation. These actions require separate approval; none were performed now.
5. Verify canonical/foreign host and Origin rejection, proxy payload/time limits,
   production rate-limit behavior, and the real Expo manifest/native bundle URLs.
   Do not loosen issuer checks to compensate for an alias/configuration mismatch.
6. Confirm `/api/healthz` is reachable without the private-development preview
   gate. A device token does not bypass that gate. Plan Pi URL/credential changes
   separately; do not send readings during this pre-publication work.

## Local validation commands

```sh
pnpm --filter @workspace/api-server run typecheck
pnpm --filter @workspace/mobile run typecheck
node --test artifacts/api-server/test/{publication-security,clerk-proxy-bounds,user-authorization,device-auth,auth-client}.test.mjs
pnpm --filter @workspace/api-server run test:device-scoping
node --test artifacts/mobile/tests/api/production-config.test.cjs
pnpm --filter @workspace/mobile run test:settings
```

The device-scoping runner creates/destroys a separate local PostgreSQL cluster,
never the application database. Its synthetic production grants are test-only.
The Settings suite signs in as the uniquely existing approved development Owner,
creates/revokes only its temporary Clerk session, authenticates intercepted API
calls, and cleans up its own fixtures. It cannot create access grants. Traces
are disabled so session credentials do not enter downloadable trace files.

A successful synthetic live-format native build proves clean compilation and
process isolation, not a working production Clerk tenant or a real deployment.
