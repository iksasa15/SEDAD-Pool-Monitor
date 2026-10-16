# Settings regression suite

Run against the **development** Expo web preview, API, and the workspace's
existing development PostgreSQL database. The suite rejects production URLs.
No Raspberry Pi, real sensors, or external services are involved.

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

Failure traces/screenshots go to `generated-artifacts/settings-tests/`, excluded
from Git and publishing. Inspect a trace with
`pnpm --filter @workspace/mobile exec playwright show-trace <trace.zip>`.
