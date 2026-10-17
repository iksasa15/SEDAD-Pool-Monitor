---
name: Browser alert testing
description: Avoiding deadlocks when rapid failed saves open browser JavaScript dialogs.
---

Handle a web dialog concurrently with the action that triggers it, rather than
awaiting click completion before accepting the dialog.

**Why:** In the Settings offline-save regression, a fast failure opened a dialog
while Playwright's click was still pending. The test waited for click completion
before accepting it, so neither could finish. Earlier runs passed, making this
look like an unrelated release-run failure.

**How to apply:** Register and handle the dialog before starting the click, await
both operations together, and retain the existing message assertions. This is
browser-dialog behavior, distinct from native React Native Alert callbacks.
