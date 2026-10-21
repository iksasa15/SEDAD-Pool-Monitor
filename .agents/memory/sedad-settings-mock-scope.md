---
name: SEDAD data and hardware scope
description: Persist mock-backed API records while keeping real Raspberry Pi hardware disconnected.
---

Use the shared backend API for Home pool status and alerts, Members, Emergency Contacts, History, Connected Devices, and Notifications. Persist these records in PostgreSQL and seed demo data only once so updates and deletions survive API restarts. Use local mock fallback only when a request is unavailable, not when a successful response is empty. Keep invite codes and camera-view sessions local. Do not connect external services or real Raspberry Pi hardware unless the user explicitly asks.

Mock fallback is read-only for Members, Emergency Contacts, Alerts, and Pool Devices. Never turn a failed API write into a local-only create, update, or deletion that appears saved. Failed device saves must restore the last confirmed status.

Endpoint configuration is preparation, not permission to connect hardware.
Adding camera/Pi/sensor URLs must not automatically start probes, streams, or
sensor polling, and endpoint values must not enter the mobile UI or bundle.

**Why:** The user explicitly requested configurable connections while keeping
hardware disconnected, mock fallback enabled, and secrets out of the UI.

**How to apply:** Keep configured/not-connected distinct from Online. Saved
mock Offline indicators are not live connectivity checks. Obtain an explicit
request before adding live adapters; server-side configuration alone is not consent.

**Why:** The user repeatedly reported data disappearing on refresh. Successful browser writes were confirmed in PostgreSQL, but failed writes were silently accepted into temporary state. The installed React Native Web implementation also makes `Alert.alert()` a no-op, so it cannot display save errors in Preview.

**How to apply:** Require API confirmation for writes, visibly report failures on web and native, refetch affected lists, and verify create → full app refresh → database/API readback. A passing curl alone does not verify the browser save path. Treat empty lists as valid data and keep mock seeding idempotent.

Manual Safety Net changes belong to a distinct activity category, not drowning alerts. Automatic changes during emergencies must not be attributed to a manual responder action.

**Why:** The requested audit trail distinguishes user controls from emergency detection and response.

**How to apply:** Preserve that distinction when extending History or adding hardware integration; do not invent risk scores for manual controls.

Mutation-based Settings release checks are development-only; never point them
at a published app or production database, and never treat passing checks as
permission to publish.

**Why:** These checks create, edit, and delete records. The release-check request
explicitly requires the running development services and development database.

**How to apply:** Retain unique test-owned fixtures and cleanup. Fail before
mutation tests when targets or prerequisites are unsafe/unavailable rather than
silently skipping tests or accepting mock success.

Release-run coordination must not lock normal application APIs or change seed
initialization.

**Why:** The release-check coordination request explicitly separates concurrent
test runs from the existing seed-concurrency work and requires normal app use
to remain unaffected.

**How to apply:** Keep coordination inside the test-run lifecycle, separate from
application table/seed locks, and preserve test-owned fixture cleanup.

Database fault-injection checks may terminate only their own dedicated,
positively identified test connection, never normal app or other users' sessions.

**Why:** The lock-loss integration request explicitly requires this safety
boundary while sharing the development database with the running app.

**How to apply:** Keep ownership checks before termination; do not select
arbitrary idle sessions or reset the database to simulate a fault.

Home's pool-status fallback also covers a completed response with no usable pool
reading. Do not apply that rule to valid empty Members/Contacts collections.

**Why:** The user requires Home's mock monitoring cards to remain available when
pool data is missing, while intentionally empty family/contact lists must remain
empty.

**How to apply:** Keep missing-pool fallback selection separate from list
fallbacks; recovery must use API readings again rather than stay on demo values.

After API data has loaded, failed refreshes must retain the last confirmed pool
readings and device-reported Safety Net state, not replace them with demo defaults.

**Why:** The user distinguishes an unavailable cold start from an outage after
saved readings have already been shown.

**How to apply:** Preserve valid cached data during HTTP/network refresh failures;
replace it when a later API response succeeds. Keep the device state independent
of the sensor field when verifying this behavior.

API-backed describes the data source, not a connection to live hardware. Demo
fallback must not imply that a real pool has been verified safe.

**Why:** The user requires a clear distinction between API data and sample
fallback while Raspberry Pi hardware remains disconnected.

**How to apply:** Use source-specific labels rather than calling API/mock data
live. Identify unavailable versus unusable API data, disclose unverified safety
for demo pool readings, and identify a device-only demo value separately from
otherwise API-backed pool readings.

An alert's Safety Net status is a historical snapshot, not a live join to the
current device status. Older alerts without that evidence keep a null snapshot.

**Why:** Later net controls must not rewrite what a previous emergency recorded,
and inventing Raised/Lowered for legacy records would fabricate safety evidence.

**How to apply:** Save the selected mock device transition and alert snapshot
together. Keep occurrence time fixed and leave responder null until someone
actually records a response. Do not backfill old events from today's device state.

History uses the pool's Asia/Riyadh timezone, regardless of the viewer's device
timezone. Keep stored event instants in UTC; timezone conversion is display-only.

**Why:** The user explicitly requires Riyadh dates and times without rewriting
historical timestamps or changing History filters.

**How to apply:** Use Intl with an explicit Asia/Riyadh timezone for every History
timestamp, including manual controls and relative calendar-day labels.
