# Stage 2 — simulated backend, in-memory only

This service is not registered with the application. It imports only Stage 1
simulation modules and these local files. No HTTP/auth middleware, PostgreSQL,
environment variables, serial/BLE/network, mobile, firmware or motors are used.
No policy, monitoring or real control is enabled.

## Ports and operations

- `types.ts`: repository transaction contract, opaque-context authorization
  verifier, associations, scoped commands, events, sessions and immutable receipts.
- `memory-repository.ts`: per-scope serial transactions, STOP-priority waiting
  queue, detached drafts/commit copies, rollback and deterministic fixture faults.
- `controller.ts`: transaction-local reconstruction of the existing Stage 1
  arbiter from its committed simulated operation journal.
- `command-service.ts`: `openSession`, `create`, `reportEvent`, `heartbeat`,
  `signal`, `list`, `get` and `history`. All are direct in-process methods, not APIs.

### Authorization and scope

The service is constructed with one trusted environment/pool scope and an explicit
association registry. It never discovers devices by name or type. Missing links,
duplicate links and a Pi assigned to multiple nets within the scope fail closed.
The registry is copied at construction; changing associations requires a new,
reviewed composition, not a client mutation.

The caller supplies an opaque verified-session context SEPARATELY from the
request body. An injected verifier checks current identity, scope, target and
operation/action under the device lock. Missing verifier/context, false permission,
revocation, wrong scope and provider failures deny. Its result is a historical
actor snapshot, not a reusable identity credential. Device operations additionally
require DEVICE identity matching the association's Pi; user operations require
USER. No actor ID/role/pool/permission fields are accepted in intent bodies.

The deterministic tests use a WeakMap of test-owned opaque contexts, scoped
permissions and revocation. This is NOT a replacement for Clerk or operational
device authentication. Those integrations are not supplied or changed.

### Intent and idempotency

`create(context, netId, intent)` requires exactly:

```ts
{
  action: "RAISE" | "LOWER" | "STOP";
  idempotencyKey: string;
  expectedSessionId: string | null;
  expectedBootId: string | null;
  expectedGeneration: string | null;
}
```

Movement requires expected fence values; STOP requires them all null and uses
current UART context. TTL is an explicit synthetic service configuration, capped
by the controller grant for movement. No operating timings are implied.

Order: acquire scoped lock, verify current permission/identity, validate explicit
association, look up actor-scoped key, compare canonical fingerprint, return
original receipt on equality; only absent keys proceed to current control and
movement checks. Fingerprints include the verified actor, trusted scope/target,
association, action and all intent fields. Canonical serialization (not a hash)
preserves key-order independence and exact decimal-string generation precision.
Keys are scoped by environment/pool/net/actor, not globally unique.

An exact replay performs no commit, does not advance IDs/history/journal and does
not require a current session or healthy execution clock. Authorization is never
replayed. Changed fingerprints reject. Retrieve current state separately:
the original PENDING creation receipt remains PENDING after execution/failure.

### Reuse and simulated rollback

No Stage 1 lifecycle/protocol/arbitration code was changed or copied. Every
operation delegates to the actual `MotorSimulation` methods and frame validator.
Since Stage 1 is mutable without a clone/transaction API, each transaction rebuilds
a private model from a deterministic operation journal using recorded fake ticks.
This is reconstruction of IN-MEMORY STATE ONLY, not automatic command delivery,
retry or hardware replay. There is no transport to which anything could be sent.

State, command history, sessions, controller journal and idempotency receipts
commit atomically. A rejected draft cannot mutate committed state. History and
returned receipts are detached/frozen; repository inspection returns copies.
Model rejections which intentionally fence ownership are recorded and committed
before the corresponding sanitized service error is returned.

Unexpected repository failure latches an out-of-transaction volatile safety fence.
Rollback leaves committed records intact; the next successful control view
reconstructs the model with communication loss and reports disabled simulated
UART outputs. New movement/events/heartbeats require explicit fresh acquisition
before the latch is cleared. Original receipts may still be read/replayed with
current authorization; they are not current control state. Corrupt journals are
denied and require investigation, not automatic reset.

Fixture failures support pre-commit rollback and loss of response after commit.
The latter retains the original receipt; retries do not write again. This models
uncertainty without claiming that real hardware was stopped by a database failure.

### Concurrency, STOP and device events

One lock per environment/pool/net is shared by all service instances using the
same repository. STOP overtakes waiting normal work, not work already running.
An in-flight movement may commit its PENDING receipt, then STOP cancels it under
the same lock. No two movement commands can remain outstanding.

Stage 1 controls STOP behavior: under UART it invalidates pending/executing work,
disables simulated output intent and retires the session; under BLE it is rejected
with BLE_OWNS_CONTROL. No automatic reacquisition or resumption occurs.
An atomic simulated STOP produces a creation event already at CONFIRMED with
OUTPUTS_DISABLED; it does not pretend to observe physical movement or rest.

`reportEvent` accepts the existing Stage 1 `event` frame. Its event sequence is
separate from the Pi-to-controller command/heartbeat sequence and BLE ack state.
After current device authorization/association, a duplicate event ID replays its
original receipt; contradictory reuse rejects. New events must match the active
session, boot, generation, command, delivery and increasing event sequence.
ACCEPTED and EXECUTING call Stage 1 admission/start; skipped lifecycle steps reject.
OUTPUTS_DISABLED ends movement with unverified position, not endpoint confirmation.
REJECTED invokes communication loss. No new physical-evidence contract is invented.

`signal` accepts only simulated bleConnect/bleDisconnect/communicationLost/reboot
operations through current device authorization. It is not a hardware interface.

## Verification

From the workspace root:

```sh
node artifacts/api-server/test/run-motor-backend-simulation-offline.mjs
node artifacts/api-server/test/run-motor-simulation-offline.mjs
pnpm --filter @workspace/api-server exec tsc --noEmit --incremental false \
  --strict --target ES2022 --module ESNext --moduleResolution bundler \
  --types node --skipLibCheck \
  src/services/motors/simulated-backend/types.ts \
  src/services/motors/simulated-backend/memory-repository.ts \
  src/services/motors/simulated-backend/controller.ts \
  src/services/motors/simulated-backend/command-service.ts
```

The runner bundles only the allowlisted Stage 1/2 sources and test file, permits
only test/assert builtins, strips inherited credentials from the child process,
uses a timeout and removes temporary output. Test transport is absent.

## Remaining limitations — not production readiness

- Memory/journal/locks/receipts are single-process and lost on restart. There is
  no distributed lock or durable repository. Reconstruction cost grows with
  history; this is test-scale storage, without production retention/pagination.
- All times share one injected monotonic simulation clock. There is no cloud
  eligibility lease, real device clock reconciliation or autonomous watchdog.
- IDs are deterministic, not production authentication tokens.
- A trusted verifier is a mandatory composition responsibility, not implemented
  operational auth. No permissions are enabled in SEDAD.
- Session creation is an authorized fixture handshake, not evidence a Pi/ESP is
  connected. The association registry does not query any database.
- No endpoint confirmation beyond Stage 1's unverified semantics is added.
- The transaction/rollback design is safe only because every effect is simulated;
  it must NOT be used to rollback/replay an external actuator operation.
- Operational database storage, HTTP, real command delivery, physical feedback
  and commissioning need separate approval and implementation.
