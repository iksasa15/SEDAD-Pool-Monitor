# Future hardware connection settings

Hardware remains disconnected. Adding configuration does **not** enable a
connection, stream, DNS lookup, health probe, or sensor poll. All current device
records, controls and readings remain mock-backed, and mock fallback stays on.

## Server-only environment variables

Configure these on the **API server**, using the workspace's secure environment
settings/Secrets (especially if a URL contains credentials or query tokens):

| Variable | Accepted endpoint |
| --- | --- |
| `SEDAD_CAMERA_STREAM_URL` | HTTP(S) or RTSP(S) camera stream |
| `SEDAD_RASPBERRY_PI_API_URL` | HTTP(S) Raspberry Pi API |
| `SEDAD_SENSOR_API_URL` | HTTP(S) sensor API |

They are optional and unset by default. Do not use `EXPO_PUBLIC_`, `VITE_`, or
other client-exposed prefixes. Do not place actual URLs or credentials in source
files, committed `.env` files, test fixtures, screenshots, logs, or chat. Restart
the existing API server after configuring variables. Never commit a populated
configuration file.

## Safe mobile display

`GET /api/pool/connections` returns configuration metadata only: fixed endpoint
labels, validity/configured indicators, and fixed explanatory messages.
It never returns endpoint values, hostnames, credentials, query tokens, parser
errors, or the environment object. The Connected Devices modal shows this
summary using the existing app styling, without editable or revealable secrets.

Not configured, invalid, and configured-but-not-connected are distinct states.
Configured does **not** mean reachable or Online. Existing Online/Offline
device cards still describe saved **mock database records**, not live probes.
Offline messages say this explicitly. Unavailable configuration requests display
a safe error and Retry; they do not disable mock monitoring or net controls.

## Enabling hardware later

This phase deliberately has no runtime hardware-enable switch. A later,
explicitly approved integration must add authenticated adapters, bounded
timeouts, reachability/health reporting, stream-format support, and controlled
credential handling. Camera RTSP configuration is not a claim that Expo can
play RTSP without an adapter. Keep stream credentials on the server or use
short-lived authorized proxy sessions; never return these environment values
to the client.

Validate/allowlist device destinations before any future server-side fetch
to avoid turning configurable URLs into an unrestricted request proxy.
The current validator is syntax/protocol validation, not a future SSRF policy.

Tests: `node --test test/device-connections.test.mjs` from the API package.
Only synthetic endpoints are used; no hardware is contacted.
