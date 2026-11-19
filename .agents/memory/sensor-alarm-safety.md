---
name: Sensor alarm safety boundaries
description: Approval and activation boundaries for automatic sensor monitoring, independent of AI and motors.
---

Automatic sensor alarms must be independent of AI and motor commands. Never invent
temperature/TDS thresholds, diagnostic meanings, water-level calibration, freshness
windows or persistence/recovery timing.

**Why:** The user explicitly required team-approved safety settings and chose a
disabled foundation while those settings are unapproved.

**How to apply:** Do not treat successful telemetry receipts, demo values, legacy
Safe/risk values or acknowledged incidents as verified safety. Keep monitoring
Unknown until configuration, persistence and operational validation are approved.
Enabling automatic rules, applying operational migrations, and publishing are
separate approval decisions. Preserve the existing manual test-alert functionality
as a distinct source; it does not establish actual drowning detection or confirmed
physical net movement.
