# Stage 4: isolated PostgreSQL motor simulation

This is an **unregistered, simulation-only** repository. Nothing imports it from
the API application. No operational database, route, auth policy, mobile, Pi,
firmware, BLE/UART transport or motor is connected. Monitoring stays Disabled /
Unknown. No physical movement or integration is claimed.

## Four-table implementation

- `motor_control_states`: aggregate counter, monotonic clock watermark,
  controller journal, row version, runtime epoch and storage fence.
- `motor_control_sessions`: every session, boot/generation fence, active flag,
  command/event sequence watermarks and exact grant/session projection.
- `motor_commands`: current versioned command, immutable scoped identity,
  internal creating `users.id`, actor-scoped creation key, canonical fingerprint
  and immutable original creation receipt.
- `motor_command_events`: append-only ordered history, unique device event IDs,
  per-session source sequences, original source fingerprints and event receipts.

No separate receipt table is needed. Full Stage 2 records are stored in bounded
JSONB projections alongside indexed/constrained scalar identity columns. This
refines the Stage 3 scalar-heavy proposal without changing Stage 1/2 contracts:
ticks/outcomes/reasons remain exact inside the validated record projection.
Every read cross-checks scalar shadows and reconstructs the complete aggregate;
missing or contradictory state is never replaced with a fresh aggregate.

The Drizzle file is a **test-only structural catalogue**, outside operational
schema discovery, not a standalone production migration. The dedicated SQL
fixture is authoritative for additional payload checks, helper functions,
protection triggers and privileges. Neither file is exported by the operational
schema index. Production generation/reconciliation remains separately blocked.

## Injected ports and startup

`PostgresMotorRepository(pool, options)` accepts an injected structural client
interface. It never imports the operational database singleton or reads an
environment variable. USER IDs are verified INTERNAL users.id snapshots, not
Clerk subjects or grants. Stage 2 still invokes its injected current verifier
inside the lock before any receipt replay or action. No permission is inferred
from a historical snapshot or SQL foreign key.

`start()` is explicit and must succeed before use. The adapter refuses non-
synthetic scope names, non-disposable database names, a missing per-run database
marker, TCP connections or a server listening on TCP. The runner alone constructs
the target/marker. These checks are defense in depth, not a claim that accepting
an arbitrary injected pool would independently authenticate infrastructure.

Exactly ONE executor per disposable database holds a dedicated session advisory
lock. A second executor is rejected; this is intentionally stricter than one
executor per net. It is NOT distributed priority scheduling or an actuator lease.
Each target has a local STOP-first waiting queue and a scoped transaction advisory
lock. STOP cannot interrupt a transaction already running; it executes next and
preempts committed simulated movement. BLE refusal is delegated unchanged.

On every startup, all heads in the configured scope are fenced and stamped with
the runtime epoch, even if the caller repeats an earlier epoch label. Old receipts
remain readable/replayable, but new movement requires fresh authorized acquisition
and a new command. Controller reconstruction is only in-memory validation. It
cannot deliver anything. Never use this journal as an external command replay log.

The simulation clock is caller-injected, not PostgreSQL now() or wall-clock time.
Tests explicitly preserve/advance its monotonic domain after restart. A reset or
invalid clock denies new processing. Historical replay needs no execution clock.

## Transactions and failures

The adapter obtains the exact association row containing the requested net and
locks that row and its Pi/net device records. It validates exact device types and
compares all persisted sessions with that approved Pi. The existing association
also requires a registered camera; the fixture supplies an explicitly synthetic
camera without requiring it to be online. No assignment is inferred or seeded in
the application. Association rebinds are denied, not silently migrated.

The complete aggregate is loaded into a detached draft. Stage 2 performs its
existing authorization, fingerprint lookup, lifecycle, arbitration and event
handling. On success the adapter validates the draft and append-only prefixes,
retires old records first, then writes commands/history/head atomically. Original
receipts are never reconstructed from current state. Exact replay rolls back its
read transaction without advancing rows, counters or histories.

Read/write validation includes strict runtime object shapes, safe integers,
canonical uint64 strings, request/frame bindings, chronological history,
version chains using actual Stage 1 transitions, receipt/state consistency,
actual Stage 1 journal reconstruction, session/grant projections and counter
high-watermarks. It is not sufficient for JSONB merely to be an object.

Errors before COMMIT rollback. An error after COMMIT was attempted reports
COMMIT_OUTCOME_UNKNOWN. There is NO automatic callback/SQL mutation retry.
The next authorized retry looks up the durable original receipt. Unexpected
storage/corruption/clock failures also latch a local fence and attempt a separate
bounded transaction to persist it. If PostgreSQL is unreachable that write cannot
be promised; the local fence remains, and fresh startup fences every recovered
head. A broken executor connection is never silently reconnected.

Connection acquisition, SQL, lock waits, idle transactions and callback/operation
time have validated bounds. Late handles are invalidated; detached commit copies
prevent escaped drafts changing committed state. Timed-out/broken connections are
destroyed. The runtime has no temporary-schema creation privilege and explicitly
places pg_temp last in its search path.

## Constraints, roles and limitations

The partial unique movement index and active-session index provide database-level
backstops in addition to locking. Source event IDs and sequences are unique;
increasing order is validated against the locked durable watermark, not inferred
from uniqueness alone. Motor aggregate keys and cross-motor foreign keys include
the full logical scope. Existing user/device references retain their global IDs;
those references alone do not prove pool membership or authorization.
uint64 values are canonical TEXT, not signed BIGINT or floating point.

The fixture creates distinct non-login table owner, read-only reader and runtime
writer roles. Repository tests use the restricted writer, not bootstrap ownership.
Writer cannot alter schema/triggers/functions, assume owner, create shadow tables,
rewrite receipts, delete commands/history, or truncate history. Append-only
triggers also reject owner DML while enabled; a superuser can disable them.
Bootstrap bypass is used ONLY to inject synthetic corruption/reset test fixtures.
Runtime prerequisite row locks require column-limited UPDATE privileges, protected
by rejection triggers. This grant pattern is test-only and needs operational
review rather than blind migration.

These are trusted-service roles, not user-specific RLS. Raw SQL access to the
writer role is NOT a user authorization capability. The adapter scopes every
aggregate query; public access is absent. Multi-executor scheduling, operational
identity composition, retention/pagination, scalable journal compaction, and
physical-endpoint confirmation are NOT implemented. CONFIRMED movement is denied
by the fixture because Stage 2 has no trusted endpoint-reporting path.

## Verification and isolation

Run only the purpose-built private runner:

```
python3 artifacts/api-server/test/run-motor-postgres-isolated.py
node artifacts/api-server/test/run-motor-simulation-offline.mjs
node artifacts/api-server/test/run-motor-backend-simulation-offline.mjs
```

The Python runner accepts NO arguments/target override, strips inherited DB,
PostgreSQL, auth and device credentials via an environment allowlist, disables
TCP, creates a private data directory/socket and owned 0600 target descriptor,
loads only the dedicated motor fixture and cleans up on success/failure/SIGTERM.
Missing local tools cause an explicit failure; no hosted fallback exists.
The test bundle rejects unexpected application imports and typechecks the new
repository/schema in isolation. No operational migration system is invoked.

The shared contract cases execute both in-memory and PostgreSQL repositories.
Additional synthetic tests cover DB constraints, restricted privileges, restart,
revoked replay, concurrency, rollback at each persistence boundary, lost commit
responses, corrupted rows, bounded callbacks and lost executor connections.
Stages 1 and 2 source/tests remain unchanged.

Operational migration history is still unresolved. Existing standalone Pi and
scoped-grant patches overlap registered generated history. No next migration
number is chosen, no journal repaired and no operational storage enabled here.
