# SEDAD receive-only BLE adapter

This adapter **only receives** notifications and prints JSON events locally.
It never imports `sender.py`, posts readings, opens an HTTP connection, loads API
credentials, controls motors, or modifies the app/database/firmware.
Nothing runs automatically, and scanning requires explicit `--listen`.

## Before connecting any real equipment

**Only offline tests have been performed.** ESP32/Pi discovery, actual notification
delivery, BlueZ permissions, RF reliability, calibration and physical position
have NOT been verified on hardware. Do not use this as a drowning detector or
motor controller. Test later on an authorized, secured bench with motor power
isolated, not on an operating pool/net.

Subscribing normally makes the Bluetooth stack enable notifications by writing
the **CCCD descriptor**. No application characteristic is written: there are no
RX writes, motor commands, acknowledgements, `PING`s or direct descriptor writes.
Unsubscription disables notifications through the stack. If even stack-managed
CCCD changes are forbidden, a notification subscription is not possible.

The supplied firmware's heartbeat watchdog stops moving motors after roughly
1.8 seconds without controller `PING`; it also handles disconnects by stopping
motors. This listener intentionally does NOT maintain that heartbeat or override
those safeguards. A connection can occupy the ESP32's available BLE connection
and interfere with another controller. Do not connect while another client is
operating equipment.

BLE service discovery is not device authentication. This firmware does not
configure authenticated BLE pairing/encryption in the inspected source. Another
advertiser could claim the same service. Optional address selection reduces
accidental selection but does not establish trusted sensor identity.

## 1. Offline check first (no packages or Bluetooth needed)

Copy/extract the package, open a terminal in `raspberry-pi/`, then run:

```sh
python3 --version
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s . -p 'test_*.py' -v
python3 ble_adapter.py --help
```

Python 3.10+ is required; the Pi's Python 3.13 is suitable. Tests use synthetic
packets and fake GATT clients only, including fake disconnects/retries. The
existing sender tests also remain offline. Neither command connects to the Pi,
ESP32, backend, Clerk or database.

## 2. Install the optional listener dependency on the Pi

These are **future Pi terminal commands**, not commands run in this workspace.
On Raspberry Pi OS/Debian:

```sh
sudo apt update
sudo apt install python3-venv bluez
python3 -m venv .ble-venv
. .ble-venv/bin/activate
python -m pip install -r ble-requirements.txt
bluetoothctl show
```

Use the local Pi environment rather than system-wide `sudo pip`. Do not copy
`.ble-venv`, tokens or local configuration into shared ZIPs/source control.
The old HTTP sender still needs only the Python standard library.

If Bluetooth is unavailable, check that the Pi's Bluetooth adapter is powered
and not blocked, and that the BlueZ service is running. Errors are printed
locally; don't run the program as root to hide a permissions/configuration
problem. Pi OS policy/permissions may need local administrator review.

## 3. Receive notifications only — later, when authorized

**This command makes a real BLE connection; it is not an offline dry run.**

```sh
python ble_adapter.py --listen
```

The adapter scans for the advertised service (not just the name `SEDAD`), connects,
verifies the GATT service/TX characteristic and subscribes. If multiple matching
devices exist, it refuses to choose automatically. Identify the intended device
locally using your Bluetooth tool, then specify its address:

```sh
python ble_adapter.py --listen --address 'YOUR_ESP32_BLUETOOTH_ADDRESS' \
  --stale-after 3 --scan-timeout 8 --connect-timeout 15 --attempts 3
```

No passwords, API URL, Clerk token or device token are required. Addresses are
not authentication. Press **Ctrl+C** to exit. Default reconnect limit is three
connection attempts with 1s/2s backoff (maximum five attempts, capped 8s delay).
Each disconnect starts a new parser/freshness session; incomplete data is never
joined across connections. After the attempt budget is exhausted, restart
manually. There is no background service installed.

## Exact protocol source

Based on the uploaded `SEDAD_ESP32.ino` (workspace filename
`SEDAD_ESP32_1793807615476.ino`), firmware string `SEDAD-MERGED-2.0`, SHA-256:

`d70177d08b94cbaab07f78f44739668e09057709b167d87642f173b368592a5a`

Source functions: `initBLE`, `notifyStatus`, `notifyText`, `publishSensors`,
`printNumber`, `updateSensors`, `MergedRxCallbacks` and `serviceMotorControl`.
The firmware itself is unchanged and is not needed to run these Python files.

| BLE item | Value |
|---|---|
| Advertised name | `SEDAD` (not used as identity) |
| Service | `7f340001-8e21-4ad3-9b5c-70421b751901` |
| TX notify | `7f340002-8e21-4ad3-9b5c-70421b751901` |
| RX write — **never accessed** | `7f340003-8e21-4ad3-9b5c-70421b751901` |

### JSON sensor notifications

`publishSensors` emits flat, newline-terminated JSON in chunks of at most
20 bytes, approximately every 600ms. `raw` preserves the parsed values as
received (not byte-for-byte JSON whitespace/number spelling):

| Raw field | Meaning |
|---|---|
| `v`, `fw` | Protocol version 1; exact firmware string above |
| `t` | Temperature **°C**, or null |
| `tds` | TDS **ppm**, or null — **not a salinity category** |
| `d` | Sensor-to-target distance **cm**, or null — **not pool depth** |
| `tds_v`, `tds_comp` | ADC voltage in volts; firmware temperature compensation flag |
| `temp_status`, `distance_status`, `tds_status` | Firmware diagnostic strings, preserved even when measurements are null |
| `net` | Firmware classification: `mixed`, `raising`, `lowering`, `up`, `down`, `stopped` |
| `pos` | Average estimated fraction 0–1; null if not all motors have known estimates |
| `pos_estimated` | Must be true; no physical-position confirmation |
| `limits` | Four-bit upper-limit switch report, not independent safety verification |
| `ack` | Firmware's last command acknowledgement counter; listener sends no ACK |
| `error`, `calibration` | System diagnostic and firmware calibration flag (not proof of valid calibration) |

Validation uses firmware numerical bounds, not pool safety thresholds:
temperature −20..85°C excluding the 85°C sentinel; TDS 0..1000ppm; range 3..400cm
(union of the firmware's two possible ToF models); voltage 0..3.3V; position
0..1. Firmware model-specific validity/diagnostics remain authoritative; the
adapter cannot infer which ToF model is physically connected. Null is retained,
never replaced with a previous reading, zero, or simulated value.

No TDS-to-salinity thresholds or distance-to-depth conversion are implemented.
Even `net: "up"`/`"down"` and `firmware_position_known: true` remain firmware
estimates/reports, not confirmed physical position. No mapping to the existing
API's `Raised`/`Lowered`, `Low`/`Normal`/`High`, or depth fields is performed.
This raw BLE output must not be passed to `sender.py` as a valid API payload.
Future integration needs approved calibration/semantics, source provenance,
camera status and a separately reviewed upload bridge.

### Other TX notifications

- `0x01`: **12 bytes**, motor number 1..4, position-known flag, upper limit flag,
  direction (0 stopped/1 up/2 down), mode 0..4, speed %, inversion flag,
  little-endian uint16 position in tenths of a percent and travel time in ms.
  Position remains estimated; unknown estimates emit null while retaining raw
  tenths-of-percent. The travel time field is firmware-clamped to uint16.
- `0x02`: up to **20 bytes total**, followed by at most 19 text bytes.
  The adapter reports the text; it never interprets it as a command.
- Binary/text notifications are handled at notification boundaries, separately
  from partial JSON. Fragmentation support applies to JSON, not arbitrarily
  split binary frames (the firmware sends those whole).

### Limits, recovery and freshness

The JSON line buffer is capped at 1024 bytes; notification input is capped at
512 bytes. A partial JSON object expires after 2 seconds. Invalid UTF-8, invalid
JSON, duplicate keys, unsupported fields/version/firmware, non-finite numbers,
wrong types and out-of-range fields produce `protocol_error`, not readings.
Schema validation is intentionally strict for this firmware version.

After noise/overflow/truncation the parser resynchronizes at the next `{`
or newline. This recovery relies on this firmware's **flat JSON without literal
`{` in diagnostic strings**; it is not a general nested JSON stream parser.
The supplied firmware does not escape its system-error string when formatting
JSON; any malformed firmware output is reported/rejected, not silently repaired.

Connection events report `waiting`, `receiving`, `stale` or `disconnected`.
Default stale timeout is 3 seconds since the last **valid sensor JSON packet**;
motor/text traffic and malformed JSON cannot keep sensors marked fresh.
Motor last-receipt ages are separate. Freshness uses the Pi's monotonic receipt
clock because this wire format has no measurement timestamp or sequence number.
`receiving` means packet receipt, NOT that measurements are valid: inspect nulls,
`unavailable_fields`, diagnostics and `error`. Firmware itself may report stale
sensors. Disconnected data is never treated as current, and no history is stored.

## Files and verification boundary

- `ble_protocol.py`: dependency-free validation, framing and freshness logic.
- `ble_adapter.py`: opt-in discovery/GATT subscription with timeouts and bounded retries.
- `test_ble_adapter.py`: offline parser/transport/CLI tests.
- `ble-requirements.txt`: optional Bleak dependency, separate from the sender.
- Existing `sender.py`, `test_sender.py` and their behavior are unchanged.

Passing tests prove only the synthetic cases and fake-client interactions.
Real BLE notification ordering/fragmentation, disconnect behavior, dependency
installation and motor/sensor behavior still require authorized hardware tests.
No deployment, visibility change or backend access is needed for this receiver.
