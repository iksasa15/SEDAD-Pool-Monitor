---
name: Pi backend access
description: Private platform access is distinct from device ingestion authorization.
---

Do not infer physical Pi-to-camera/net relationships from singleton records,
names, or matching device types. Leave links unassigned until explicitly
confirmed by the user.

**Why:** The user requires preserving existing identities and records without
guessing hardware associations; one record per type is not approval.

**How to apply:** Ask for the exact Pi and target devices before establishing a
link. Preparation and successful isolated tests do not authorize live uploads.

A successful curl from inside the workspace does not establish that the Pi can
reach the same development URL.

**Why:** The Pi received a 307 to Replit Shield despite workspace requests
returning 200. That is an edge access restriction, not an Express route failure.

**How to apply:** Verify external access from the device. Keep preview privacy
enabled; use supported environment-specific external access tokens. Consult
current Replit docs for prerequisites rather than copying browser credentials.

Keep the Replit edge credential separate from the SEDAD device credential.
Preparation does not authorize publishing or turning on camera hardware.

**Why:** Private platform access and one device's ingestion permission serve
different purposes; the user explicitly prohibited protection bypasses and
publishing during preparation.

**How to apply:** Reserve Authorization for the platform token, keep app device
secrets server-side/Pi-side only, and require explicit authorization before a
publish or a live-hardware connection. Legacy app CRUD authorization must be
reviewed before any public exposure; protecting ingestion alone is not enough.
