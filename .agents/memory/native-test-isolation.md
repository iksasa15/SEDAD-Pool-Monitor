---
name: Native test isolation
description: Avoid React Query timer leaks and asynchronous state races in offline native component tests.
---

In native component tests, give both queries and mutations infinite test-only
garbage-collection times, then unmount renderers and clear the isolated client.

**Why:** Finite mutation-cache timers kept Jest alive after its assertions had
finished. Clearing only the query cache or waiting for the native Alert callback
was insufficient to settle all scheduled work.

**How to apply:** Keep these settings confined to the test harness, not the app.
Await restored button/cache state separately from the error callback; React
Query's observer updates can arrive on the next tick.

Keep the native Jest preset aligned with the installed React Native version,
and React Test Renderer exactly aligned with React.

**Why:** Current Expo Jest tooling uses a separately installed React Native
preset; older release metadata within the same Expo major advertised a different
peer requirement than the installed release.

**How to apply:** Inspect the installed preset's peer requirements during
upgrades instead of relying on metadata from the first release of that major.
