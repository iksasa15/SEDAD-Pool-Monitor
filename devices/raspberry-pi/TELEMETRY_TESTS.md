# Offline ESP32 telemetry sender contract tests

Run from the project root (standard library only):

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover \
  -s devices/raspberry-pi -p 'test_esp32_telemetry_sender.py' -v
```

## What this verifies

- A **test-only reference mapping** of the UART `type: sensor` packet to
  `POST /api/pool/esp32-telemetry`, based on the current generated API validator.
- All eleven request keys, finite numeric types, original values/units,
  required diagnostic strings, and explicit nullable distance/depth.
- The existing `sender.py` HTTP transport under **in-memory contract injection**:
  exact URL, POST, synthetic device-token header, timeout, confirmation handling,
  authentication errors, blocked redirects, ambiguous failures and retry limits.
- One-attempt mode; optional bounded backoff only for DNS failure, connection
  refusal or HTTP 429. An uncertain save must not automatically be repeated.

Every test blocks socket connections, DNS, real urllib openers and urlopen.
All credentials are synthetic literals. Tests do not read environment secrets,
open UART/BLE, call the API, query databases or change application behavior.

## Important limits

This is **not** verification of `/home/sedad/sedad_monitor.py` on the Pi.
That live file is unavailable here. No runnable UART-to-telemetry integration is
installed by these tests. The repository's `sender.py` remains unchanged and
still targets the legacy `/api/pool/sensor-readings` contract.

The reference validator and raw endpoint selector live inside the test file.
Passing mapping tests establishes the proposed design, not its installation
on hardware. HTTP tests do execute the existing sender transport with its
validator/endpoint patched for the duration of each call only.

The API currently defines status fields as strings, without a UART enum.
The proposed sender rejects nonstrings, empty/whitespace-padded strings and
control characters, but preserves otherwise unknown firmware status strings.
Its checks are intentionally stricter than the current API's plain string
validation; no backend validation or firmware status vocabulary was changed.

The test invocation performs no environment reads for device credentials.
It does not verify token configuration, platform private-preview access,
real server responses, production schema readiness, UART fragmentation or
real hardware delivery. The monitor's process-wide one-send latch also needs
to be tested against the actual script once a current copy is available.
