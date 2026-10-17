---
name: Preview accessibility mapping
description: Native accessibility props do not necessarily become equivalent ARIA attributes in the Expo web preview.
---

Verify the rendered browser accessibility attributes before using them as test
selectors or proof of a selected screen.

**Why:** This Expo web preview did not expose `aria-selected` from native
`accessibilityState.selected`, even while tab navigation reached the correct
screen. Native source props alone therefore did not establish the browser contract.

**How to apply:** Confirm navigation with the actual route and unique visible
screen content, or inspect and use attributes the runtime really exposes. Keep
native accessibility-prop checks distinct from browser DOM assertions; recheck
this mapping after framework changes rather than assuming permanent behavior.
