---
name: Expo upgrades and workspace resolution
description: Preserve real React module identity and pending-event tests through Expo dependency upgrades.
---

After a filtered pnpm framework upgrade, run a frozen install at the workspace
root before assessing all workspaces. Verify React module identity through the
shared client's query dependency, not merely the mobile package's version.

**Why:** Filtered resolution can update the lockfile while other workspace links
remain stale, and a shared React peer can resolve separately despite a correct
mobile version. Both caused misleading upgrade failures.

**How to apply:** Use the shared library's development peer context and matching
workspace declaration packages; do not force unrelated runtime React versions.
After dependencies are aligned, clear a stale incremental type cache rather
than weakening compiler checks.

Asynchronous test event APIs must not await an intentionally held request
before the test can reject/resolve that request.

**Why:** A testing-library upgrade changed event completion semantics and made
pending-delete tests deadlock although the application event handler still
worked.

**How to apply:** Retain the event promise, assert pending state, settle the mock
transport, then await completion. Preserve failure and disabled-state assertions.
