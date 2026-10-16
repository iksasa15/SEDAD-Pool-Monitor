---
name: SEDAD data and hardware scope
description: Persist mock-backed API records while keeping real Raspberry Pi hardware disconnected.
---

Use the shared backend API for Home pool status and alerts, Members, Emergency Contacts, History, Connected Devices, and Notifications. Persist these records in PostgreSQL and seed demo data only once so updates and deletions survive API restarts. Use local mock fallback only when a request is unavailable, not when a successful response is empty. Keep invite codes and camera-view sessions local. Do not connect external services or real Raspberry Pi hardware unless the user explicitly asks.

**Why:** The user requested persistent database storage and API-backed app data while explicitly deferring real Raspberry Pi hardware and external services.

**How to apply:** Use typed API hooks backed by the database; treat empty lists as valid data, and keep mock seeding idempotent so deleted records are not restored on restart.
