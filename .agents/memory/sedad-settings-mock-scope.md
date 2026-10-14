---
name: SEDAD Settings mock-only scope
description: Keep Settings actions local and mock-only unless the user asks for real service integrations.
---

Use local mock data for SEDAD Settings actions such as invite codes, member changes, emergency contacts, camera-view sessions, and connected-device status. Do not connect external services or Raspberry Pi hardware for these Settings flows unless the user explicitly asks.

**Why:** The user requested mock-only Settings behavior and explicitly deferred real services.

**How to apply:** Keep these interactions local while preserving existing API or hardware integrations elsewhere in the app.
