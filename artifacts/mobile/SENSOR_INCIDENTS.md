# Mobile sensor incidents

This is a separate experience, not a reinterpretation of manual/legacy alerts.
Monitoring remains Disabled / Unknown. No action permissions, storage wiring,
database configuration, notifications or physical integrations are enabled here.

## API boundaries

- Hooks delegate to the generated client and its authenticated transport.
- Home and History require an actual registered Raspberry Pi and an explicitly
  entered configured rule key. The API currently has no discovery endpoint;
  there are no guessed rule identifiers, demo incidents or fabricated policies.
- Severity is not in the current incident DTO. It is explicitly unavailable,
  never inferred from lifecycle status, rule names or manual-alert risk scores.
- Opening a row uses `/emergency?source=sensor-incident` with its exact selectors.
  Other emergency navigation continues to use the unchanged legacy screen.
- Backend scope, actor provenance and action authorization remain authoritative.
  The UI does not infer sensor-action permission from Owner/Admin/Member.
- A sensor-action POST returning 403 is an operation denial, not evidence that
  the user's entire pool grant was revoked. Every 401, incident-read 403 and
  existing endpoint retains the shared transport's prior session-failure behavior.

## Cache, errors and actions

- Incident queries use owner/device/rule-scoped keys within the existing
  session-owned QueryClient. Cached incident data is hidden on authorization loss.
- List and lifecycle pagination use independent server-provided cursors.
- A 503, including `ALARM_STORAGE_NOT_CONFIGURED`, is explicitly unavailable,
  never an empty result. Retained snapshots are visibly stale and read-only.
- The 15-second stale time measures the API snapshot, not telemetry age or
  physical safety. Unknown monitoring can never be promoted to Safe by this UI.
- Offline-manager changes and network failures are handled. Network failures are
  labelled "offline or unreachable"; native physical connectivity is not claimed
  to have been independently measured.
- Dates are formatted at display time in `Asia/Riyadh`, without changing instants.
- Actions use current incident/state versions. Historical, stale, offline or
  unavailable details cannot initiate new actions. No optimistic lifecycle update.
- Every new intent has a random idempotency key and immutable request body.
  Transport errors, 20-second aborts, malformed receipts and server failures
  retain that exact body/key for an explicit retry. No automatic write retries,
  background queued writes, or new intents while delivery is ambiguous.
- Saved pending intent and receipt are memory-only, scoped to the authenticated
  cache lifetime, and survive screen navigation. Process termination/sign-out
  does not retain them on disk; after restarting, re-read current server state.
  The server's version checks and lifecycle rules remain mandatory.
- A committed replay receipt may describe an older transition. It never replaces
  the current incident record; the query data is invalidated and refreshed.
- A 409 requires explicit latest-state review before creating another intent.
  A 401/403 is denied and never automatically retried.

## Verification

`pnpm --filter @workspace/mobile run typecheck`

`pnpm --filter @workspace/mobile run test:settings:native`

The native suite uses actual generated hooks, QueryClient, screens and DTOs,
with test-owned mocked transport only. It does not reach Clerk, application APIs,
PostgreSQL or hardware. The private alarm PostgreSQL regression runner creates
and destroys its own isolated socket-only cluster; it never uses operational
connection settings.

The release-check/Playwright workflow targets running services and database-backed
fixtures. Do not substitute it for these isolated tests or run it against
operational services as part of this feature verification.
