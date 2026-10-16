---
name: SEDAD Settings mock-only scope
description: Keep Settings actions local and mock-only unless the user asks for real service integrations.
---

Use the shared backend API for Home pool status and alerts, Members, Emergency Contacts, History, Connected Devices, and Notifications. The API is mock-seeded; use local mock fallback only when a request is unavailable, not when a successful response is empty. Keep invite codes and camera-view sessions local. Do not connect external services or real Raspberry Pi hardware unless the user explicitly asks.

**Why:** The user requested API-backed app data while explicitly deferring real Raspberry Pi hardware and external services.

**How to apply:** Use typed API hooks for the listed data flows and treat an empty list as valid API data; fall back to mock records only for network or server failures.
