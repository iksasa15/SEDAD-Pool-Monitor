# Opt-in ESP32 UART-to-telemetry bridge

`esp32_uart_bridge.py` is separate from the existing monitor and legacy sender.
It imports the dedicated `esp32_telemetry_sender.py`, not `sender.py`.
No hardware is contacted by importing the module or running its offline tests.

## What it does

- Reads `/dev/serial0`, 115200 baud, 8N1 with a one-second serial read timeout.
- Buffers partial UTF-8 JSON bytes until newline, including across timeouts.
- Accepts CRLF. Ignores blank lines and non-sensor status/ack messages.
- Bounds each line to 64 KiB; oversized lines are discarded through the next
  newline before parsing resumes. Malformed packets do not stop monitoring.
- Validates sensor packets with the actual telemetry sender's strict parser
  and mapping. All ten sensor/status fields are required; `deviceId` comes from
  configuration. A conflicting packet ID is rejected.
- Preserves temperature, TDS, voltage and raw distance/depth units, including
  explicit nulls. No salinity thresholds, inferred depths or confirmed physical
  net positions are manufactured.
- Prints fixed diagnostic messages, not packet bodies, statuses, credentials,
  device identities, URLs, response bodies or exception details.
- Never writes to serial, resets buffers, changes hardware configuration, or
  sends motor commands.

## Setup later on the Pi

These commands are instructions only; none were run on hardware during development.

1. Copy `esp32_uart_bridge.py` and `esp32_telemetry_sender.py` into the same directory.
2. Ensure pyserial is available. On Raspberry Pi OS, an operator can install
   the `python3-serial` system package using the normal package manager.
3. Configure `SEDAD_DEVICE_ID` securely in the Pi's environment. Do not paste
   credentials into source, packet files, screenshots, chat or shell history.
4. Ensure the UART port is already configured and permitted for your user.
   This bridge does not enable UART, change GPIO or adjust permissions.
5. Stop any other reader of `/dev/serial0` first. Running the old monitor and
   bridge concurrently can split/consume each other's incoming bytes.

Start in the default, network-free validation mode:

```sh
python3 esp32_uart_bridge.py
# Equivalent:
python3 esp32_uart_bridge.py --dry-run
```

This opens serial when run on the Pi, but never reads the device token or API URL
and never invokes HTTP. Ctrl+C stops monitoring. A serial disconnect stops it
without an automatic restart. An incomplete trailing line is never uploaded.

## Sending requires separate approval

Only an explicit `--send` enables HTTP. It requires the existing secure
`SEDAD_DEVICE_ID`, `SEDAD_DEVICE_TOKEN` and `SEDAD_API_URL` environment entries.
The API base must be HTTPS and end in `/api`. The sender targets
`POST /api/pool/esp32-telemetry` and uses `X-SEDAD-Device-Token`.

**At most one valid packet gets one upload attempt per process run.** Invalid
packets and status/ack packets do not consume that allowance. The latch is set
before starting the upload worker; failures never enable another attempt.
UART monitoring continues while HTTP runs on a background worker. A confirmed
upload does not enable continuous sending.

The sender's timeout is 10 seconds per socket operation, not a hard wall-clock
deadline. Redirects and ambiguous delivery failures are never retried.
If the bridge exits while an upload is in progress, the result may be unknown:
check the saved records before manually restarting in send mode. Do not run
this bridge under an automatic restart service with `--send`.

This document does not authorize a hardware run or upload. API access,
registration, schema readiness and any platform access gate must be checked
separately before an operator approves a send.

## Offline tests

From the project root:

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover \
  -s devices/raspberry-pi -p 'test_esp32_uart_bridge.py' -v
```

Tests inject fake serial input and mocked sender calls, block DNS/socket/HTTP
entry points, and use synthetic credential mappings only. They cover byte
fragmentation, timeouts, UTF-8 splits, malformed/missing data, nulls, oversized
lines, ignored status/ack packets, safe output, single-attempt behavior,
nonblocking worker dispatch, disconnects and fake serial CLI configuration.

Passing offline tests does not establish physical UART delivery, wiring,
permissions, camera/net position, live authentication or a successful API save.
The existing `sedad_monitor.py` on the Pi and legacy `sender.py` remain untouched.
