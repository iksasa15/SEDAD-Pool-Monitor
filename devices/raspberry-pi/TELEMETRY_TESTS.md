# ESP32 telemetry sender and offline tests

Run from the project root (standard library only):

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover \
  -s devices/raspberry-pi -p 'test_esp32_telemetry_sender.py' -v
```

## Module

`esp32_telemetry_sender.py` is a dedicated, standard-library-only raw telemetry
sender. It does not import or change the legacy `sender.py`.

- `parse_packet(raw)` validates bounded JSON syntax, rejecting duplicate keys
  and nonfinite literals.
- `map_uart_packet(packet, configured_device_id)` maps an already parsed
  `type: sensor` packet to the exact raw telemetry request.
- `send_packet(packet, environ=...)` explicitly reads `SEDAD_API_URL`,
  `SEDAD_DEVICE_ID`, and `SEDAD_DEVICE_TOKEN` from the environment at call time
  and sends a packet. Do not call it from a UART loop without a send limit.
- `post_reading(...)` is the lower-level validated HTTP transport.

There is no network or environment credential lookup on import, no UART/BLE
connection, no simulator, no scheduled sending and no background retry daemon.

## Safe use

Set the three environment variables securely on the Pi, not in source code,
chat, packet files or shell history. The HTTPS API base must end in `/api`,
without embedded credentials, a query or a fragment. No local IP is hardcoded.

Validate a saved real UART packet offline first:

```sh
python3 esp32_telemetry_sender.py --packet-file reading.json --dry-run
```

Dry run is the default; it needs only `SEDAD_DEVICE_ID` and does not read the
token or API URL. It never prints packet data, identity or credentials.
The packet file must contain `type: sensor` and all ten telemetry value/status
fields. Both `distance` and `water_depth` must be present, even when null.

Only after separate approval and confirmation of API/schema readiness, an
operator can use the explicit `--send` flag with the same packet file.
It defaults to one HTTP attempt. There is no repeated-send loop. This document
does not authorize a send and no send was performed during implementation.

Timeout is a bounded **per-socket-operation** timeout (default 10 seconds,
allowed 1–30), not a hard wall-clock deadline for DNS or slow-drip responses.
Optional `--attempts` accepts 1–4; only DNS failure, connection refusal and
HTTP 429 may retry, with 0.5/1/2-second backoff. Never automatically restart the
program after an uncertain result: the API has no idempotency key.

Redirects are blocked and ambient HTTP proxy discovery is disabled. TLS
certificate validation remains enabled. Platform private-preview protection
is not bypassed: a redirect to its login gate is a terminal error. This module
does not accept a platform bypass token or Clerk user credentials.

## What the tests verify

- The **actual module's** UART-to-API mapping and strict validators.
- All eleven request keys, finite numeric types, original values/units,
  required diagnostic strings, and explicit nullable distance/depth.
- The actual new sender's HTTP transport with a mocked opener:
  exact URL, POST, synthetic device-token header, timeout, confirmation handling,
  authentication errors, blocked redirects, ambiguous failures and retry limits.
- Environment binding using synthetic mappings, default offline CLI behavior,
  explicit one-send CLI behavior, strict JSON parsing and response confirmation.
- One-attempt mode; optional bounded backoff only for DNS failure, connection
  refusal or HTTP 429. An uncertain save must not automatically be repeated.

Every test blocks socket connections, DNS, real urllib openers and urlopen.
All credentials are synthetic literals. Tests do not read environment secrets,
open UART/BLE, call the API, query databases or change application behavior.

There is no reference adapter or patched validator/endpoint in the tests.
The repository's legacy `sender.py` remains unchanged and still targets
`/api/pool/sensor-readings`.

## Important limits

This is **not** verification or modification of `/home/sedad/sedad_monitor.py`
on the Pi. The new module is ready to import into a future approved UART
integration, but no remote script was installed or modified.

The API currently defines status fields as strings, without a UART enum.
The new sender rejects nonstrings, empty/whitespace-padded strings and
control characters, but preserves otherwise unknown firmware status strings.
Its checks are intentionally stricter than the current API's plain string
validation; no backend validation or firmware status vocabulary was changed.

The test invocation performs no environment reads for device credentials.
It does not verify token configuration, platform private-preview access,
real server responses, production schema readiness, UART fragmentation or
real hardware delivery. A monitor's process-wide one-send latch still needs
integration testing when a current monitor copy is available.
