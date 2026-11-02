# User authentication and existing pool access

Clerk validates user sessions. Authentication does **not** grant pool access.
The app's existing records describe one legacy pool dataset; they have no
per-row tenant/ownership keys. Do not claim this is a multi-pool backend.

## Existing records and explicit approval

`user_access_grants` is an initially empty, separate authorization bridge.
It links a verified Clerk subject to an existing application user and the exact
`sedad-existing-pool` scope. No existing records are moved, renamed, or assigned
on signup/login. A signed-in account without a grant receives HTTP 403 and sees
**Pool access pending**, not demo readings or a successful mock login.

Before the first owner link, obtain the user's verified Clerk email/account ID
and their explicit confirmation that it may access the existing pool and Owner
profile. A seeded profile email alone is not evidence of ownership. Do not
select the first newly signed-up account or grant access by matching a name.

Operator-only command, dry-run by default:

```
pnpm --filter @workspace/api-server exec tsx scripts/link-owner.ts \
  --existing-user-id <confirmed-existing-owner-profile-id> \
  --clerk-user-id <confirmed-clerk-user-id> \
  --verified-email <confirmed-verified-email> \
  --confirm-existing-pool-owner
```

After user confirmation, add `--apply`. It checks the email is verified by Clerk,
checks the selected existing profile is Owner, and inserts only the access link.
It refuses conflicts instead of overwriting them. This is a trusted-operator
tool, not a public API. Do not use it to assign real data to test accounts.
Revoke access with an operator-reviewed `revoked_at` update; never delete records
to revoke access. Re-check approval separately in production: Clerk identities
are environment-specific.

## Route policy

- GET `/api/healthz`: public minimal health only.
- POST `/api/pool/sensor-readings`: separate `X-SEDAD-Device-Token` middleware.
  A Clerk session does not substitute for this credential. Device credentials
  do not grant any other API access.
- Other routes: valid Clerk user session **and** non-revoked database grant
  with recognized role and exact legacy-pool scope.
- Owner/Admin: existing pool read/manage routes. Member: read routes and
  acknowledge alerts. Notification preferences and profile GET/PATCH are
  self-only. Profile PATCH cannot change role or email. `/users` listing is
  Owner/Admin-only. New routes fail closed until reviewed.
- Alert responses and manual net activity take responder identity from the
  authenticated principal, never the client/demo account.
- JSON 401: unauthenticated; JSON 403: unapproved or forbidden; verification
  failure: explicit error. No mutation silently falls back to local success.

## Expo

The existing custom login styling is retained. Email/password sign-in and
email verification use Clerk; signup is available without pool access.
Google/Apple use Clerk SSO and require the provider to be enabled in the
workspace Auth pane. Unsupported/unfinished verification is reported, not
accepted as a login. Password recovery still requires administrator assistance.

Native Expo uses SecureStore-backed Clerk token caching and passes a fresh
Clerk Bearer session token via the shared API client's getter. Web Preview uses
Clerk's browser session cookie with the existing same-origin API relay, not a
long-lived bearer token in localStorage.

401/403 responses unmount protected monitoring, clear React Query data, and
show sign-in/access-pending recovery. Logout cancels requests, clears query and
mutation caches, removes notification preference caches, unmounts monitoring
and alarms, and calls Clerk sign-out. No device token enters the app.

## Configuration and limits

Managed Clerk keys are provisioned through Replit; no keys need to be pasted
into source or chat. Expo dev/build forward only the publishable key and
optional managed proxy URL. Configure OAuth providers through the Auth pane
if used. Do not expose the secret key in an EXPO_PUBLIC variable.

Trusted browser origins come from the existing Replit development/Expo domain
and managed published-domain environment variables; cross-origin browser
responses are not broadly allowed. Native Bearer requests need no CORS.
Review the origin allowlist and native redirect configuration when introducing
an independent backend/domain. Publishing/visibility changes are not part of
this implementation.

No hardware connection, device credential provisioning, data reset, production
migration, or owner grant is performed automatically. Before any future
multi-pool support, add actual per-pool ownership and scope every repository
query; this single legacy dataset bridge must not be reused as global access
to multiple tenants.
