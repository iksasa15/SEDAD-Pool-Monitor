# Settings regression suite

Run against the **development** Expo web preview, API, and the workspace's
existing development PostgreSQL database. The suite rejects production URLs.
No Raspberry Pi, real sensors, or external services are involved.

The project validation named **`settings-release`** runs the same command below.
It is an explicitly runnable release check, not a publishing action or an
automatic production test.

```sh
# Start the existing API and Expo workflows first.
pnpm --filter @workspace/mobile run test:settings
```

In Replit, the runner uses `REPLIT_EXPO_DEV_DOMAIN` for the app and
`REPLIT_DEV_DOMAIN` for `/api`. Outside that environment, provide
`SETTINGS_TEST_APP_URL` and `SETTINGS_TEST_API_URL` pointing to running local
development servers. The normal development database configuration must be
available to Node; never supply a production database.

Replit's preinstalled Chromium is detected automatically. Elsewhere, install
the browser with `pnpm --filter @workspace/mobile exec playwright install chromium`.
For other environments with a preinstalled compatible Chromium, set
`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to its executable instead of downloading
Playwright's browser.

## Coverage

- Members and Contacts: failed POST/PATCH/DELETE leave forms/records intact;
  pending controls disable; successful UI writes reach the real API, survive a
  full browser reload, and deleted records stay deleted.
- Devices: failed manual control rolls back; Raise/Lower buttons disable while
  saving; successful changes persist through the API/database and full reload.
- Automatic device PATCH failure: a stubbed emergency alert triggers the real
  provider path, then a failed PATCH restores the last saved status without a
  browser reload. No real emergency alert is created.
- Initial loading, unavailable API/read-only demo fallback, visible write errors,
  retry recovery, and successful empty lists without resurrected mock records.

The manual control endpoint is now POST
`/pool/devices/{id}/safety-net-actions`; generic automatic changes still use
PATCH `/pool/devices/{id}`. Both paths are covered.

## Isolation and cleanup

Tests run serially, with a fresh browser context per test and no automatic retry.
Names/emails/device IDs contain a random per-test identifier. Cleanup deletes
only explicitly tracked test emails, contact names, temporary device IDs, and
audit rows belonging to those temporary devices. Cleanup runs even if an
assertion fails; a cleanup failure fails the run rather than being hidden.

Device tests insert a disposable device, then filter the browser's device-list
response so its controls select that device instead of the family's Safety Net.
Its status writes and reload reads still use the real API and database.
Seeded records are never deleted, reset, or modified.

Failure evidence goes to
`generated-artifacts/settings-tests/runs/<timestamp-uuid>/`, excluded from Git
and publishing. Inspect a trace with
`pnpm --filter @workspace/mobile exec playwright show-trace <trace.zip>`.

## Release prerequisites and failure behavior

Before any mutation test runs, the global setup:

1. Rejects production mode, production/external URLs, malformed URLs, embedded
   credentials, and query/fragment-bearing target URLs.
2. Launches and closes Chromium to confirm the browser and its runtime work.
3. Checks that the existing Expo development workflow serves the Settings page.
4. Connects read-only to the development database, with bounded connection/query
   timeouts, and checks the required Settings/audit tables.
5. Acquires a nonblocking PostgreSQL advisory lock reserved for Settings release
   checks. A second run fails here with retry guidance, before API/database
   snapshots or test fixture mutations.
6. Checks the existing API endpoints, compares member/contact/device IDs and
   update timestamps with the fixture database, and verifies list/record shapes.

No test fixtures are created before these checks succeed. No workflow is
started or duplicated by the runner. Use the existing **artifacts/mobile: expo**
and **artifacts/api-server: API Server** workflows; ensure their API and fixture
database configuration refer to the same development database.

Missing/unreachable services, schema problems, incompatible browsers, and
database/API mismatches fail the command with a nonzero exit code and a specific
remediation message. Nothing is silently skipped or replaced with mock success.
The diagnostic is retained at
`generated-artifacts/settings-tests/runs/<run-id>/artifacts/preflight-failure.txt`. Database connection
errors and API response bodies are deliberately not dumped into that file.

Run the prerequisite guard tests without services, database, or a browser:

```sh
pnpm --filter @workspace/mobile run test:settings:preflight
```

Those tests use Node 24's TypeScript stripping and do not execute any mutations.
They cover rejected targets and each fail-fast stage. The normal Settings suite
still owns the unique fixture creation/cleanup and browser failure traces.

## Finding evidence after a rerun

Always invoke `pnpm --filter @workspace/mobile run test:settings`; its launcher
creates a fresh run identifier and passes it to Playwright and its workers.
Normal Playwright filters/flags are forwarded, for example
`pnpm --filter @workspace/mobile run test:settings --grep "Members"`.
Direct `playwright test` invocations must not reuse an old run identifier.
Browser installation and `playwright show-trace` do not require the launcher.

Each invocation prints its evidence directory and final summary path:

```text
generated-artifacts/settings-tests/
  latest.json
  runs/<timestamp-uuid>/
    summary.json
    artifacts/
      preflight-failure.txt          # when configuration/preflight fails
      <case>/test-failed-1.png       # when Playwright captures a failed test
      <case>/trace.zip
```

`latest.json` points to the most recently started invocation's summary and
artifacts. `summary.json` gives its phase, status, timestamps, totals, and
per-test status/file/line/relative attachment paths. It remains outside
Playwright's disposable output folder. A later run or Playwright output cleanup
cannot erase an earlier run's evidence. Failed configuration/launcher runs also
receive a final summary even if the reporter cannot start. `--list` is labeled
`listed`, not a passed release check.

The store keeps the **five newest completed runs plus active runs**. Runs whose
launcher has exited unexpectedly become `interrupted` on the next retention
pass. Live launchers are never pruned. Legacy flat files, foreign folders,
symlinks, and invalid metadata are left untouched rather than deleted.
This retention is local only; it does not upload evidence or publish the app.

Summaries deliberately omit test stdout/stderr, inline attachment bodies,
error messages, service URLs, and API responses. Traces/screenshots can still
contain test data, so review them before sharing. The entire parent folder
remains excluded by both `.gitignore` and `.replitignore`.

Run the offline evidence-store/reporter checks with:

```sh
pnpm --filter @workspace/mobile run test:settings:evidence
```

These verify preflight diagnostic and browser attachment preservation across
reruns, summaries, retention, interrupted-run recovery, and safe cleanup.
They do not add or execute any app scenarios.

## Overlapping release checks

The exclusive release slot is held on a dedicated database session until
Playwright global teardown, after workers finish their unique-record cleanup.
Setup failure releases it immediately. Teardown always destroys the dedicated
session, even if explicit unlock fails; PostgreSQL also releases session locks
when the runner disconnects or exits. A lost lock connection cancels the running
check rather than letting it proceed unprotected.

This is only coordination between Settings release checks using the same
development database. It does not lock application tables, normal API requests,
or seed initialization. Do not disable the guard or delete demo/user records to
get past a busy release slot. Wait for the active run to finish or stop it
gracefully, then retry the normal command.

Run focused overlap/error/teardown checks without services:

```sh
pnpm --filter @workspace/mobile run test:settings:lock
```

## Controlled database lock-session loss check

With the existing development Expo/API workflows and database running:

```sh
pnpm --filter @workspace/mobile run test:settings:lock:integration
```

This separate infrastructure suite is **not** added to the normal app
scenarios. It starts a child Playwright run using the real global setup and
test-owned member/contact/device fixtures, then terminates only its dedicated
lock session. Termination requires the exact backend PID, random run-specific
`application_name`, current database/user, and matching granted advisory lock.
It never selects or terminates normal app or other users' sessions.

The check requires PostgreSQL permission to terminate the caller's own session;
it fails rather than skipping if that is unavailable. It verifies cancellation,
no subsequent probe execution, worker fixture cleanup before emergency cleanup,
an interrupted/failed summary linked to `lock-session.json` with state `lost`,
continued normal API availability, and a fresh child run acquiring/releasing
the lock successfully. A final safeguard removes only that probe's UUID records
if an assertion fails. No table reset, seed change, hardware, or production
target is involved.

Every release run now tags its dedicated lock connection with a short UUID
identity and records its PID/state in run-local `lock-session.json`. The file
contains no connection string, credentials, API response, or user record data.
The short identity avoids PostgreSQL's 63-byte application-name truncation.

## Home fallback coverage

The release suite also includes `home-fallback.spec.ts`. Each case gets a fresh
browser context/cache and checks Safe, 28°C, Low salinity, 1.4 m, Camera Online,
and Safety Net Lowered after HTTP 503, network failure, JSON `null`, or empty 204
responses. It uses the current Home layout and Refresh control, not test-only UI.

Recovery fetches the real API, then projects distinctive read-only response
values inside that browser so the assertions prove Home switched away from the
fallback. It verifies unchanged Home navigation, working Settings/Home tabs,
and no API writes. All request interceptions are awaited/removed afterward.
No sensors, devices, member/contact records, or alert histories are modified.
Successful empty Members/Contacts lists retain their separate empty-list
contract; the additional no-data fallback applies only to pool status.

To run just these cases through the normal development prerequisite/lock guard:

```sh
pnpm --filter @workspace/mobile run test:settings --grep "Home fallback"
```

## Cached Home readings during refresh failures

The same file also checks the reverse sequence for HTTP 503 and network loss:
valid, distinctive API readings → failed scheduled polling (including retries)
→ failed manual Refresh (including retries) → newer API readings. The device's
Safety Net state deliberately differs from the sensor field to confirm that the
last confirmed device state remains visible. A DOM observer catches transient
empty screens or replacement with demo temperature/net values during the outage.
Recovery changes all readings, and Settings/Home navigation keeps the new values.

All projections/interceptions are confined to a fresh browser context, with no
database writes, and removed in `finally`.

```sh
pnpm --filter @workspace/mobile run test:settings --grep "Home cached readings"
```

## Home data-source indication

Home explicitly identifies demo fallback as either API unavailable or no usable
API data (null, empty 204, or an invalid sensor-reading shape). Tests check the
safety disclaimer, polite accessibility announcement, sample timestamp text,
and DEMO camera pill (including the full-screen viewer). A successful recovery
removes the demo notice and uses the API pill; cached API readings during a failed
refresh remain identified as API-backed, not demo or live hardware data.

A separate read-only case verifies the partial fallback: valid pool API readings
with an unavailable device API identify only the Safety Net status as demo, retain
the actual API pool message, and clear the notice when device data recovers.
No real hardware integration is involved.

## Saved-reading freshness

Source and freshness are separate: a failed refresh keeps cached readings labeled
API-backed, with separate saved-pool and saved-device warnings. Their receipt
times come from successful usable query fetches, not the sample `updatedAt` field,
a button click, an optimistic cache edit, or a rollback. These are client receipt
times displayed in the device locale, **not sensor measurement/capture times**.

The cached-reading HTTP 503/network cases verify frozen receipt text during failed
polling/manual refreshes, independent warning labels, no demo replacement, and
new receipt text plus cleared warnings after recovery and tab navigation.
Interceptions remain read-only and test-context scoped.

`alert-history.spec.ts` exercises the real emergency POST, response PATCH,
History entry, reload, and the unchanged All/Real/False alarm filters. It checks
the same alert ID through the API and PostgreSQL, including original occurrence
time, risk 92, responder, response status, and the saved Raised net snapshot.
It uses the fixture-owned Safety Net and deletes only its exact returned alert
ID plus fixture-owned device records. Existing family devices and alerts are
never reset. Legacy alerts without a net snapshot remain valid with null.

`monitoring-database.spec.ts` verifies saved temperature/salinity/depth and
independently changed Camera/Raspberry Pi/Safety Net statuses through the real
API, Home Refresh, full app reload/login, and reopening Connected Devices. A
second case confirms the existing mock fallback when monitoring APIs return 503.
The database case creates fixture-owned primary devices and a latest reading,
removes only its exact reading ID, and lets the owned-device fixture clean up
its devices. It never overwrites or deletes existing family records. A full
reload of Home follows the existing Splash/Login entry flow; tests log back in
rather than changing navigation or adding authentication persistence.

`device-connections.spec.ts` checks redacted configuration metadata, the new
section inside the existing device modal, its close control, all three
configuration states, explicit mock-offline messages, unavailable/retry behavior,
and continued monitoring. These are read-only tests; offline device states and
configuration outages are browser-only interceptions, not database mutations.
The API's `test/device-connections.test.mjs` separately verifies synthetic URL
validation, credential redaction, permanently disabled hardware in this phase,
and no network access.

The cached HTTP 503 and network-failure cases also visit History → Home and
Settings → Home **while both monitoring endpoints are still failing**. After
each round trip they verify the active Home tab, all saved readings, the distinct
device-backed Safety Net state, API source labels, unchanged receipt text, and
the complete pool/device warning text. No API writes may occur. The Home-only
transient-render guard is stopped before deliberately leaving Home so that
another screen's expected content is not classified as an empty Home render.
Recovery then clears both warnings on the returned Home screen without
navigating away. All response projections are removed in `finally`.

## Paused/offline refreshes

`home-offline.spec.ts` loads distinct API readings, takes its fresh browser context
offline, and presses Refresh. It verifies separate paused/offline labels, no new
monitoring requests while paused, unchanged API-backed cards, and frozen receipt
text. After reconnect, both responses are held: the labels change to awaiting API
data, but neither the readings nor receipt advance. Only released usable responses
clear the notices and update the cards. Network state and all routes are restored
in `finally`, and API writes are forbidden.

Shared reading assertions live in `home-assertions.ts` so the offline and
failure/recovery suites use the same six-card checks without importing another
test file.
