# Pre-publication hardening — not a deployment instruction

Nothing here publishes the app, changes visibility, or approves an account.

## Open security findings

See the workspace-root `SECURITY_REVIEW.md` for the latest full review.
Compatible fixes and tested URL-decoder/Zod migrations removed all Critical
and High findings. Five Moderate findings remain in build/test tooling after
the SDK 58 upgrade. This is not a security all-clear or approval to publish.
SDK 58 Router removes the old query-string/decoder chain; its now-unused patch
and scoped override were removed together. Do not reintroduce that old chain,
suppress findings, or force incompatible overrides simply to clear the scanner.
See `../mobile/SDK58_UPGRADE.md` for upgrade checks and device-validation limits.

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

### Supported route: production database SQL console

Replit Support has confirmed to the owner that the **production database SQL
console** is the supported approval route. The two SQL blocks below are
operator-run templates for a separately authorized future approval. They have
not been executed. They are data approval, not schema migrations. Do not run
them in the development console, application startup, or a public endpoint.

#### Identity and approval prerequisites

1. Confirm the console's selected database is **Production** for this project,
   after a separately authorized publication and preservation/copy verification.
   `current_database()` alone does not prove that it is production. Confirm the
   intended existing Owner and device associations were preserved; do not create
   or rename an Owner to make the checks pass.
2. In **Users & Auth → Production**, locate the exact intended account and open
   its available user details. Copy its **Clerk user ID** (`user_...`), not a
   session ID, application profile ID, or a development account ID. Manually
   confirm at least one email address has **verified** status, and confirm that
   this is the account explicitly approved by the owner. An email address being
   displayed, or matching a development email, is not verification or approval.
   If the pane does not expose the exact ID or verified status, stop and ask
   Support for supported production user-detail access; do not infer either.
3. Obtain the **expected issuer** from the actual managed production
   `pk_live_...` publishable configuration, using the existing
   `src/services/grant-identity.ts` `issuerFromKey` rule: remove `pk_live_`,
   Base64-decode the remainder, require a hostname followed by `$`, remove only
   that terminal `$`, lowercase the hostname, and prefix `https://`.
   This uses a publishable key, never a secret key. Do not copy keys or tokens
   into this document, SQL history, third-party JWT sites, or chat.
   The issuer is the Clerk identity issuer, **not** the app hostname or
   `/api/__clerk` proxy URL.
4. Independently confirm that exact issuer belongs to the **production**
   instance, using managed production configuration/Support or server-verified
   production session claims. The verified `iss` must equal the derived issuer,
   and the verified `sub` must equal the account's copied Clerk user ID. Decoding
   an unverified JWT is not proof. No app code changes are required by this
   procedure; if this evidence is unavailable, stop.
5. Obtain explicit approval for the exact tuple `(production, issuer,
   Clerk subject, existing Owner ID, sedad-existing-pool)`. Record a private
   approval reference containing 8–160 ASCII letters/digits/spaces/`_`/`.`/`-`.
   Choose a UTC expiry ending in `Z`, strictly in the future and no more than
   24 hours ahead. The expiry gates this one-time approval; it does **not**
   expire the resulting grant. Do not auto-approve by matching email.
6. Keep the real identity and approval details in the operator's private
   records, not committed documentation. SQL history will contain identifiers
   and the approval reference, but must never contain credentials.

**Boundary:** SQL cannot contact Clerk to verify the account/email, derive the
issuer from runtime credentials, or prove `NODE_ENV`/live keys/the selected
database environment. These script checks become the explicit manual checks
above. The booleans below are operator attestations, not cryptographic proof.
The existing TypeScript script performs an exact live Clerk lookup; this SQL
procedure is not a substitute for that lookup unless its manual prerequisites
are completed. Current advanced Clerk dashboard access requires personal Pro;
this procedure does not rely on that dashboard or request a purchase.

#### Block 1 — read-only inspection

Replace the three placeholders privately. This block changes no records and
does not authorize an account. Inspect the selected Owner (exact ID, role
`Owner`) and every related scoped row, including revocations. Rows marked
`blocks_this_approval` must be absent before a new grant can be created.
Related grants for other issuers/environments and legacy grants are shown for
context, not treated as production authorization. Resolve any unexpected
identity/history with the owner; never delete a revocation to make this pass.

```sql
BEGIN TRANSACTION READ ONLY;

WITH p AS (
  SELECT
    '<PRODUCTION_ISSUER>'::text AS issuer,
    '<PRODUCTION_CLERK_SUBJECT>'::text AS subject,
    '<EXISTING_OWNER_ID>'::text AS owner_id
)
SELECT jsonb_build_object(
  'database', current_database(),
  'selected_owner', (
    SELECT to_jsonb(u)
    FROM public.users AS u, p
    WHERE u.id = p.owner_id
  ),
  'selected_owner_is_owner', EXISTS (
    SELECT 1 FROM public.users AS u, p
    WHERE u.id = p.owner_id AND u.role = 'Owner'
  ),
  'owner_candidates', (
    SELECT coalesce(jsonb_agg(to_jsonb(u) ORDER BY u.id), '[]'::jsonb)
    FROM public.users AS u WHERE u.role = 'Owner'
  ),
  'related_scoped_grants', (
    SELECT coalesce(jsonb_agg(
      to_jsonb(g) || jsonb_build_object(
        'blocks_this_approval',
        g.environment = 'production' AND g.issuer = p.issuer,
        'is_revoked', g.revoked_at IS NOT NULL
      )
      ORDER BY g.environment, g.issuer, g.clerk_subject
    ), '[]'::jsonb)
    FROM public.scoped_access_grants AS g, p
    WHERE g.user_id = p.owner_id OR g.clerk_subject = p.subject
  ),
  'legacy_development_grants_context_only', (
    SELECT coalesce(jsonb_agg(to_jsonb(g) ORDER BY g.clerk_subject), '[]'::jsonb)
    FROM public.user_access_grants AS g, p
    WHERE g.user_id = p.owner_id OR g.clerk_subject = p.subject
  )
);

COMMIT;
```

#### Block 2 — one explicitly approved insert, never an upsert

**Do not run now.** Replace all placeholders and set the four attestations to
`true` only after completing their checks and obtaining explicit approval.
Use only the approved values, and preserve SQL quoting. The template fails
closed unchanged. Enter an absolute UTC expiry such as the format
`YYYY-MM-DDTHH:MM:SSZ`, not a rolling expression like `now() + interval '1 day'`.

Execute the **whole block in one console execution/session**, including
`BEGIN` and `COMMIT`. If the console cannot execute a transaction with a
PostgreSQL `DO` block, stop and ask Support; do not split it across sessions.
It rechecks after locking, inserts exactly one row, and never updates, deletes,
replaces or reactivates any grant. Even an identical existing active grant
causes refusal, just as the operator script does.

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $owner_approval$
DECLARE
  v_issuer text := '<PRODUCTION_ISSUER>';
  v_expected_issuer text := '<EXPECTED_ISSUER_FROM_LIVE_CONFIGURATION>';
  v_subject text := '<PRODUCTION_CLERK_SUBJECT>';
  v_owner_id text := '<EXISTING_OWNER_ID>';
  v_reference text := '<EXPLICIT_APPROVAL_REFERENCE>';
  v_expiry_text text := '<UTC_APPROVAL_EXPIRY>';
  v_expiry timestamptz;
  v_production_console_confirmed boolean := false;
  v_managed_live_configuration_confirmed boolean := false;
  v_exact_account_and_verified_email_confirmed boolean := false;
  v_owner_explicitly_approved boolean := false;
  v_inserted integer;
BEGIN
  IF (
    v_production_console_confirmed
    AND v_managed_live_configuration_confirmed
    AND v_exact_account_and_verified_email_confirmed
    AND v_owner_explicitly_approved
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Missing production identity, verification or explicit approval checks';
  END IF;

  IF v_issuer IS NULL OR v_expected_issuer IS NULL
     OR v_issuer <> v_expected_issuer
     OR v_issuer !~ '^https://[a-z0-9][a-z0-9.-]*$'
     OR v_issuer ~ '(^https://localhost$|[.]accounts[.]dev$|[.]replit[.]dev$)'
     OR v_subject IS NULL OR v_subject !~ '^user_[A-Za-z0-9]+$'
     OR v_owner_id IS NULL OR v_owner_id !~ '^[A-Za-z0-9_-]{1,100}$'
     OR v_reference IS NULL OR v_reference !~ '^[A-Za-z0-9 _.-]{8,160}$'
     OR v_expiry_text IS NULL
     OR v_expiry_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?Z$'
  THEN
    RAISE EXCEPTION 'Invalid, unreplaced or mismatched approval values';
  END IF;

  v_expiry := v_expiry_text::timestamptz;
  IF NOT isfinite(v_expiry)
     OR v_expiry <= clock_timestamp()
     OR v_expiry > clock_timestamp() + interval '24 hours'
  THEN
    RAISE EXCEPTION 'Approval expiry must be future UTC and within 24 hours';
  END IF;

  PERFORM u.id FROM public.users AS u
  WHERE u.id = v_owner_id AND u.role = 'Owner'
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exact existing Owner profile not found';
  END IF;

  -- Briefly serialize grant writes, including attempts to insert into an empty
  -- conflict set. This is stronger than the script's existing-row locks.
  LOCK TABLE public.scoped_access_grants IN SHARE ROW EXCLUSIVE MODE;

  PERFORM g.clerk_subject FROM public.scoped_access_grants AS g
  WHERE g.environment = 'production' AND g.issuer = v_issuer
    AND (g.user_id = v_owner_id OR g.clerk_subject = v_subject)
  FOR UPDATE;
  IF FOUND THEN
    RAISE EXCEPTION 'Existing active/revoked/conflicting grant; nothing replaced or reactivated';
  END IF;

  -- Locks may have waited: the explicit approval must still be valid now.
  IF v_expiry <= clock_timestamp() THEN
    RAISE EXCEPTION 'Approval expired while waiting for locks';
  END IF;

  INSERT INTO public.scoped_access_grants
    (environment, issuer, clerk_subject, user_id, pool_scope,
     approval_reference, approved_at, revoked_at)
  VALUES
    ('production', v_issuer, v_subject, v_owner_id, 'sedad-existing-pool',
     v_reference, clock_timestamp(), NULL);
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one new production grant';
  END IF;
  RAISE NOTICE 'Created exactly one explicitly approved production grant';
END;
$owner_approval$;

COMMIT;
```

On any exception, the transaction is aborted and cannot commit its insert.
If the console keeps the failed transaction open, use its rollback control
before trying anything else. Do not weaken a check or remove a conflicting row.
After a confirmed successful commit, rerun **Block 1** with the same identity:
expect exactly one new active production row for the approved tuple, with the
approval reference and `revoked_at = NULL`. It will now correctly be marked as
blocking a repeat approval. Compare against the pre-approval inspection;
development grants and existing rows must remain unchanged. A failed or
uncertain response is not permission to insert again blindly.

This procedure changes no user/profile roles, legacy grants, devices,
associations or readings. Database ownership/permissions and schema are
unchanged. Production still never falls back to a development grant.
No SQL blocks were executed during documentation preparation.

Platform reference: [Replit Clerk Auth](https://docs.replit.com/features/auth-and-identity/clerk-auth).
The production SQL-console execution route is based on the owner's explicit
Support confirmation, not a claimed production-shell facility.

### Existing executable — optional reference, not a required console step

The compiled operator command is `artifacts/api-server/dist/approve-production-owner.mjs`.
It is built with the API, never imported by startup, and has no HTTP endpoint.
The SQL-console procedure above replaces the need to provision a production
shell. Do not run both approval paths for the same grant.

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

Production shell execution of this optional executable remains unprovisioned;
it is no longer a prerequisite because Support confirmed the SQL-console path.
Use only the supported production console procedure above unless a separate
supported operator runtime is explicitly provided. Never work around this with
a public approval route, development credentials, or copied production secrets.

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
node --test artifacts/api-server/test/{publication-security,clerk-proxy-bounds,user-authorization,device-auth,auth-client,schema-migration}.test.mjs
pnpm --filter @workspace/api-server run test:device-scoping
node --test artifacts/mobile/tests/api/{production-config,static-server-security,url-decoder-security}.test.cjs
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
