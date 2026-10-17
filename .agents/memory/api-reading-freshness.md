---
name: API reading freshness
description: Keep monitoring source, client fetch receipt time, and failed-refresh state distinct.
---

Client receipt time means a usable monitoring fetch reached the app, not when a
sensor measured the pool or when a button was pressed.

**Why:** Mock `updatedAt` strings are not trustworthy timestamps, and React Query
also advances `dataUpdatedAt` during optimistic Safety Net cache edits and
rollback—even when no API save succeeded.

**How to apply:** Track successful non-manual query fetch events using their query
metadata. Do not treat manual cache success actions as new monitoring receipts.
Keep failed-refresh warnings until that fetch recovers; starting a retry or rolling
back a cache edit must not clear them. Track pool and device fetches independently.
Valid cached readings remain API-sourced during outages, not demo. Any future
retention of valid readings across unusable responses must preserve their last
valid receipt rather than claim that an empty response refreshed them.

A paused request is not a completed failure, and reconnecting is not a receipt.

**Why:** React Query may pause work offline without emitting an error, then resume
before any response reaches the app. The user requires saved-reading indications
to remain until usable API data actually arrives.

**How to apply:** Distinguish paused/offline from awaiting usable data and failed
requests. Keep receipt times unchanged across pause/continue and unusable resumed
responses; only a usable monitoring fetch establishes the next receipt.
