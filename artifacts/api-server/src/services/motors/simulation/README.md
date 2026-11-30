# Stage 1 motor-control simulation

This directory is **not connected** to the application, telemetry, database,
Pi, BLE, firmware, mobile, GPIO or motors. Nothing runs on import. Outputs are
in-memory simulation intent, never actuator feedback. No wall-clock, timer,
environment variable, transport, logging or hardware API is used.

## Running only these tests

From the workspace root:

```sh
node artifacts/api-server/test/run-motor-simulation-offline.mjs
pnpm --filter @workspace/api-server exec tsc --noEmit --incremental false --strict --target ES2022 \
  --module ESNext --moduleResolution bundler --types node --skipLibCheck \
  src/services/motors/simulation/model.ts \
  src/services/motors/simulation/protocol.ts \
  src/services/motors/simulation/arbiter.ts
```

The runner allowlists the test and these three modules, permits only Node's
test/assert imports, bundles to a temporary directory, removes inherited
credentials from the test child, sets a timeout and removes temporary output.
No package scripts, operational configuration or application imports change.

## Approved ownership rules

- BLE connection immediately disables simulated UART outputs, fails pending,
  accepted and executing UART work, and increments ownership generation.
- BLE disconnect returns to NONE, not UART. Reacquisition requires a never-used
  session ID and a new command/delivery; old generations remain fenced.
- UART STOP cannot override BLE. It is rejected with `BLE_OWNS_CONTROL`.
- Under UART, STOP bypasses pending movement, disables outputs before completing,
  fails outstanding movement and retires the session/grant. No automatic resume.
- Invalid or uncertain control input while UART owns control fences the session.
  A duplicate is explicitly rejected, never interpreted as another movement.
- Session loss, reboot or communication loss never automatically replays work.
  UART IDs/acks do not read or modify the existing BLE `lastAck`.

These are project requirements, not claims about the installed ESP firmware.

## Lifecycle

| From | Valid destinations |
|---|---|
| PENDING | ACCEPTED, FAILED, EXPIRED |
| ACCEPTED | EXECUTING for movement; CONFIRMED for STOP; FAILED |
| EXECUTING | CONFIRMED, FAILED |
| CONFIRMED / FAILED / EXPIRED | None |

Self-transitions, reopening and contradictory evidence are rejected.
EXPIRED is only for a pending command at/after its admission deadline.
An accepted command missing its start deadline fails instead.
Acceptance never drives simulated outputs; `start()` is a separate operation.
Execution describes output intent, not physical movement.

RAISE/LOWER confirmation requires an explicitly supplied, matching simulated
verified endpoint. An upper-switch bit, timer, `positionKnown`, estimate or unknown
feedback alone is insufficient. STOP confirmation means OUTPUTS_DISABLED, never
physically stationary. `snapshot()` always reports physicalPosition UNKNOWN and
physicallyStationary null. A future trusted evidence classifier is required;
the simulated `verified` flag is NOT a security/provenance mechanism.

## Protocol (simulation v1, not a firmware/API contract)

All frames are flat objects, `type: "control"`, `v: 1`, and a `kind`.
Every listed field is required; unknown fields, duplicate/escaped-duplicate
names, nested values, nonfinite numbers, invalid UTF-8 and unsafe integers fail.
Sensor packets are not control frames.

| Kind | Fields in addition to type, v, kind |
|---|---|
| hello | bootId, generation |
| acquire | bootId, generation, sessionId |
| grant | bootId, generation, sessionId, grantId, challengeId, expiresAtTick, heartbeatUntilTick, sessionUntilTick |
| heartbeat | bootId, generation, sessionId, sequence, challengeId |
| command | bootId, generation, sessionId, commandId, deliveryId, sequence, action, expiresAtTick, grantId |
| event | bootId, generation, sessionId, eventId, commandId, deliveryId, sequence, event |
| release | bootId, generation, sessionId |

IDs: 1–96 ASCII alphanumeric/underscore/hyphen, starting alphanumeric.
generation: canonical uint64 decimal string; sequence: positive canonical uint64
decimal string. Conversion is BigInt, never Number. Ticks: nonnegative safe
integer milliseconds in the injected controller-monotonic domain, not UTC.
action: RAISE/LOWER/STOP. STOP requires grantId null; movement requires an ID.
event: ACCEPTED/EXECUTING/OUTPUTS_DISABLED/REJECTED. Event frames cannot grant
ownership or confirm physical position.

Frames end in LF (CRLF accepted), max 4096 payload bytes excluding LF. The
incremental decoder retains bounded partial bytes across empty reads/timeouts,
discards an oversized line until LF, and has explicit reconnect reset.
Errors are codes only; raw frames are never logged.

`MotorSimulation.receive()` accepts acquire/heartbeat/command/release only;
peer-supplied hello/grant/event frames cannot impersonate controller authority.
`receiveBytes()` composes the decoder and arbiter, fences UART on a corrupted
control batch, and refuses to process later frames in that batch. Fencing also
resets partial bytes. A future demultiplexer must route only control bytes here,
without treating ordinary sensor packets as control errors.

## Clock, capacity and deliberately conservative limits

All durations are mandatory constructor inputs; test numbers are **synthetic,
not approved operating timings**. Enforce grantMs <= heartbeatMs <= sessionMs.
Fake clock values must be monotonic safe integers; exceptions/backwards/unsafe
clock values fence UART motion.

One movement may be pending/accepted/executing. Each session gets one movement
grant and has a fixed absolute expiry; heartbeat does not renew that grant or
the absolute session. A fresh one-use heartbeat challenge and increasing sequence
are required for renewal. Admission/start deadlines are controller-local;
continued execution is bounded by heartbeat and absolute session deadlines.

Every operation checks deadlines; `tick()` is the explicit fake-clock watchdog.
There is NO scheduled or real-time watchdog. A future firmware implementation
must independently meet bounded stop latency and rollover-safe tick arithmetic.

History/retired-session/boot collections are bounded by maxRecords. Exhaustion
fails closed rather than evicting duplicate/fencing evidence. A valid STOP still
disables UART intent if its receipt cannot be retained at capacity. Simulation
grant/challenge IDs are deterministic local tokens, NOT authenticated wire
credentials. This is not a production controller or a durable replay journal.

## Remaining integration gates

No backend/cloud lease, authorization, persistence, serial owner, Pi agent,
firmware integration, lower endpoint sensor, verified physical feedback, real
watchdog or hardware test is supplied here. Cloud-loss safety needs a separate
trusted cloud eligibility lease; a local heartbeat alone cannot prove it.
BLE protocol and all sensor/GPIO/motor settings remain untouched.
Use an explicitly reviewed adapter in a later simulated phase; do not import
this model into application routes or firmware to activate motors.
