# Explicit device scoping

Sensor ingestion now requires a confirmed row in `pi_device_associations`:
`pi_device_id` -> `camera_device_id` and `safety_net_device_id`. No associations
are inferred or seeded, even when there is only one device of each type.

After verifying `X-SEDAD-Device-Token`, middleware supplies a server-owned Pi
identity bound to `SEDAD_DEVICE_ID`. The body must still name that same Pi for
contract compatibility; camera/net IDs in a request cannot choose update targets.
The repository independently rejects identity mismatches.

A registered but unassigned/misconfigured Pi receives HTTP **409** with
`code: "DEVICE_ASSOCIATIONS_REQUIRED"`. No reading is saved and no device state
is changed. Missing/wrong credentials remain 401; mismatched Pi identity and
non-Pi registrations remain 403. Pi authentication remains separate from Clerk.

In one database transaction, the association and typed device records are locked,
then only those exact camera/net IDs and that Pi's last-seen are updated alongside
the new reading. A failed write rolls everything back. Reading edits that change
camera/net status use the same association rather than broad type updates.
Unassigned historical readings cannot change device statuses through that path.

The additive development migration adds only the empty association table.
Existing records, IDs, timestamps, grants and seed markers are not rewritten.
The initially observed devices are `raspberry-pi-main`, `camera-garden` and
`safety-net-main`. **No link was created**: the owner must explicitly confirm
whether those exact targets belong to that Pi before an operator adds a link.
There is no public/mobile association-management endpoint.

The association FKs restrict deletion; unique target constraints prevent two
Pi associations from reusing the same camera or Safety Net. Types are checked
again under transaction locks before any ingestion write.

This is device-group scoping, not multi-pool tenancy. User grants still authorize
the legacy single pool, lists/status selection remain global, and there is no
pool foreign key or per-device credential registry. The environment config still
authenticates one Pi per server. Do not introduce another independently owned
pool until pool-scoped reads, writes and ownership are implemented.

Focused verification (requires local PostgreSQL tools, Python 3 and Node):

```sh
pnpm --filter @workspace/api-server run test:device-scoping
```

This starts a temporary socket-only PostgreSQL cluster with synthetic devices,
runs real HTTP POSTs and repository transactions there, then removes the cluster.
It never inherits the saved database or real device credentials and does not send
readings to a published app or physical device.

# Pi sensor ingestion: platform access and device authorization

Nothing has been published or made public. Camera rendering and physical
hardware remain disconnected; this route accepts simulated measurements only.
No database migration, deletion, or seed reset is required.

## Two separate access checks

1. Replit private preview/deployment protection happens **before Express**.
   A 307 redirect to `replit.com/__replshield` is not an API success. Use
   Replit's supported **external access token**, sent as
   `Authorization: Bearer <external-access-token>`. Do not copy browser
   cookies, disable privacy, scrape login pages, or follow redirects with secrets.
2. SEDAD's `POST /api/pool/sensor-readings` additionally requires
   `X-SEDAD-Device-Token: <device-secret>`. It is a different secret from the
   Replit token. No other route accepts it as general app authorization.

Official reference:
https://docs.replit.com/features/deployment-customization/external-access-tokens

External access tokens are environment-specific: **Development** for
`.replit.dev`, **Production** for the published endpoint. Current Replit
guidance requires an initial **private publish** before these token controls
are available. If unavailable now, wait for an authorized private publish;
there is no unauthenticated development endpoint to offer instead.

## Server configuration (not provisioned by this change)

Set using Replit Secrets on the API service, including its eventual production
environment. Never put these in Expo public variables, source code or mobile UI.

- `SEDAD_DEVICE_TOKEN`: a unique cryptographically random secret, at least
  32 bytes in its stored string representation. Generate with a secure
  password manager or `secrets.token_urlsafe(32)` in a trusted local process.
  Do not paste generated output in chat or logs.
- `SEDAD_DEVICE_ID`: ID of the existing registered **Raspberry Pi** device.
  This is an identifier, not a password. Resolve it using the existing
  `/api/pool/devices` read route through authorized platform access.

Missing/weak configuration returns **503**, with no reading inserted.
Missing/wrong device header returns **401**. A mismatched ID, nonexistent
device or non-Pi device returns **403**. A valid identity but invalid reading
returns **400**; success is **201**. Constant-time digest comparison is used.
Rotation: replace the server secret, restart the service, and update the Pi's
secret. This single-device setup has no overlap/key registry yet.

The app's read routes, settings, and mobile API clients are unchanged and must
never contain this device token. Existing sensor PATCH and other CRUD routes
are **not** newly protected by this token. Do not expose the whole API publicly:
it still needs broader user/device authorization before public deployment.
A platform external access token grants access through the private edge, not
fine-grained permissions on all of those legacy routes.

## Pi request contract

Use Python 3.13's standard HTTPS client or another HTTPS-capable client.
The existing request body remains:

```json
{
  "deviceId": "<registered Raspberry Pi device ID>",
  "temperature": 28,
  "salinity": "Low",
  "depth": 1.4,
  "cameraStatus": "Offline",
  "safetyNetStatus": "Lowered"
}
```

Headers:

```text
Content-Type: application/json
Authorization: Bearer <environment-specific Replit external access token>
X-SEDAD-Device-Token: <SEDAD device secret>
```

Temperature is Celsius (-10..60); depth is meters (0..10).
Salinity is Low/Normal/High, not a numeric concentration. Camera is
Online/Offline; net is Lowered/Raised. The server assigns the ID and UTC
receipt timestamp. The endpoint does not accept a Pi sample timestamp.

Store both Pi-side credentials in an owner-readable credential file outside
source control (e.g. mode 0600), or a systemd credential facility; do not put
them in command-line arguments or print full HTTP requests. Validate HTTPS,
retain normal certificate verification, bound request timeouts, reject
redirects, and treat non-201 responses as failed writes. Use backoff for
connection/503 failures, but do not blindly retry an ambiguous POST: there is
not yet an idempotency key, so retries can create duplicate readings.

As before, an accepted reading persists in PostgreSQL and updates **all**
Camera and Safety Net mock records from its submitted statuses, plus the
source device's lastSeen. There is no physical camera stream or net command.
Keep cameraStatus Offline until real hardware is installed and validated.

## Stable HTTPS endpoint (requires later explicit publish permission)

1. Keep the development preview private. Do not change it to work around Shield.
2. Configure the existing API artifact for a **Private** published service.
   Autoscale supports a request-driven HTTPS API; Reserved VM is an option
   if continuous server processes are required. The Pi running continuously
   does not itself require a continuously executing server process.
3. Review the production database/schema and configure the production secrets.
   Publishing does not mean every existing development record is automatically
   kept synchronized with production. Plan any required data transfer explicitly;
   do not reset or replace the development database.
4. After the user authorizes publishing, retrieve the actual published URL
   from deployment metadata. Do not invent a `.replit.app` hostname.
5. Create a **Production external access token** in Publishing security settings.
   Configure its expiry/rotation; store it securely on the Pi.
6. On the Pi set the verified published origin plus `/api` as its API base.
   GET `/healthz` with the platform token first; require JSON HTTP 200,
   not a redirect or login HTML. Then explicitly authorize one simulated POST
   and verify the saved result through the API/app.

There is currently no verified production URL. Neither an app device token
nor a Development external access token turns the dev URL into a stable one.

## Tests

From the API package:

```text
node --test test/device-auth.test.mjs test/device-connections.test.mjs
```

Unit tests use synthetic secrets only and never write database records.
