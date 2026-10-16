---
name: Release evidence lifecycle
description: Playwright lifecycle and artifact-creation distinctions that matter when retaining failure evidence.
---

Use actual test-start events, not collection events, to distinguish browser-test
failures from failed prerequisites.

**Why:** Playwright can emit `onBegin` even after global setup has failed and no
test ran. Treating that hook as execution mislabeled real preflight failures.

**How to apply:** Preserve the prerequisite phase until a test actually starts;
verify failed-setup behavior through the real runner, not reporter mocks alone.

A failure before the page fixture exists may legitimately have no screenshot.

**Why:** A short test deadline can expire during browser/page setup, before
Playwright can capture an image. Missing images in that case are not evidence
that retention deleted them.

**How to apply:** Check whether artifacts were created before diagnosing loss.
Verify image/trace retention using a failure after page creation, while keeping
the existing app scenarios unchanged.
