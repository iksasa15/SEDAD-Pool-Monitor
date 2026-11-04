---
name: BLE measurement safety
description: User-required limits on interpreting ESP32 telemetry and future upload bridges.
---

Preserve raw temperature, TDS ppm, range distance cm, diagnostics and estimated
net position. Do not infer salinity categories, convert range directly to pool
depth, or report an estimated position as confirmed physical position.

**Why:** The user explicitly prohibited those interpretations. Existing API
categories are not sufficient justification for inventing a hardware mapping.

**How to apply:** Any future BLE-to-API bridge needs separately approved
measurement semantics and calibration. Receive-only preparation does not
authorize BLE commands, heartbeat writes, hardware tests or uploads.
