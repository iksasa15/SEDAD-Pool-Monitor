---
name: Native test isolation
description: Avoid cache-timer leaks, asynchronous state races, and the experimental RNTL text-validator crash in native tests.
---

In native component tests, give both queries and mutations infinite test-only
garbage-collection times, then unmount renderers and clear the isolated client.

**Why:** Finite mutation-cache timers kept Jest alive after its assertions had
finished. Clearing only the query cache or waiting for the native Alert callback
was insufficient to settle all scheduled work.

**How to apply:** Keep these settings confined to the test harness, not the app.
Await restored button/cache state separately from the error callback; React
Query's observer updates can arrive on the next tick.

Await the installed testing library's `render` result, not just its event helpers.

**Why:** The installed native testing stack returns an asynchronous render result.
A synchronous mount wrapper can return a Promise rather than a renderer; selector
failures then conceal that the component and transport have not been inspected.

**How to apply:** Use asynchronous mounting helpers and await them before querying
the tree. Do not carry synchronous-render assumptions across native test upgrades.

Do not run asynchronous native `fireEvent` calls concurrently. To test two
submissions within one render, use one harness event that invokes the operation
twice synchronously.

**Why:** Overlapping `act` scopes corrupted the renderer state and caused later,
unrelated tests to render no elements. Native host test nodes also need not
expose a callable `onPress` prop.

**How to apply:** Await each normal UI event; use a dedicated harness callback
for same-tick races rather than concurrent event helpers or host-prop calls.

Keep the native Jest preset aligned with the installed React Native version,
and React Test Renderer exactly aligned with React.

**Why:** Current Expo Jest tooling uses a separately installed React Native
preset; older release metadata within the same Expo major advertised a different
peer requirement than the installed release.

**How to apply:** Inspect the installed preset's peer requirements during
upgrades instead of relying on metadata from the first release of that major.

Avoid RNTL 13.3.3's experimental string-validation render option with the installed
React 19 renderer; validate rendered text containers explicitly after updates.

**Why:** The option's Profiler callback accesses its renderer before initialization
on the initial commit, throwing before the component can be tested.

**How to apply:** Keep normal native rendering and inspect the resulting host tree
for strings outside Text containers. Reevaluate the option after a library upgrade;
do not disable normal React concurrency or patch dependencies to work around it.

The bundled Reanimated Jest mock may import native Worklets initialization before
supplying its mock implementation in the installed SDK 58 dependency combination.

**Why:** Importing the bundled mock failed on `loadUnpackersWithCode`, before a
component test could render.

**How to apply:** For display-only tests, use narrow test-local animation/gesture
transport stubs while rendering the actual screen and child components. Do not
claim pinch gestures or native animation behavior were verified by those tests.
