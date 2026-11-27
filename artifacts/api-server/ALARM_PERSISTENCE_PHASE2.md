# Phase 2: isolated alarm persistence

## Current status and authority

The PostgreSQL adapter, row mappers, action receipt replay, trusted incident
service/API and mobile client integration exist. The adapter is **not registered
with an operational pool**. The default incident service still returns
`ALARM_STORAGE_NOT_CONFIGURED`; action permissions default to deny. Monitoring
remains Disabled / Unknown. Policy approval always fails closed.

The SQL fixtures are **provisional disposable-test definitions**, not approved
operational migrations. The private PostgreSQL runner executes them inside its
own temporary cluster. Older claims that the SQL is unexecuted, the adapter does
not exist, or receipt replay is deferred no longer describe current code.

## Discovery and execution boundaries

Operational Drizzle discovery selects `lib/db/src/schema/index.ts`. Alarm fixtures,
helpers, repository and tests remain outside that discovery path and are not in
the migration journal. No operational schema, grants, history, device association
or manual alert is changed by this increment.

`scripts/post-merge.sh` contains a database push. Do not use it to test or install
this increment. Do not register the provisional fixture in the migration journal.

The isolated runner rejects target arguments and inherits no DB, PG, service,
credential, TLS or preload configuration. It creates a private temporary HOME,
data directory and Unix socket; TCP is disabled. Configuration is internally
generated, exact-key checked, and has no hosted/external target fallback. All
committed synthetic data disappears with the owned cluster. SIGKILL/host loss
can still require cleanup of that owned temporary cluster.

## Four-table storage contract

- `alarm_policies`: Draft and historical Approved policy revisions.
- `alarm_rule_states`: durable ordering, policy identity, retired IDs and counters.
- `sensor_incidents`: lifecycle snapshot and optimistic versions.
- `sensor_incident_transitions`: append-only history and immutable action receipts.

K is environment + fixed pool scope + device ID + rule key. Device FKs establish
existence, not device type or pool authorization. The application obtains scope
from verified access; no pool table or device ownership is invented.

Explicit row projections and Phase 1 codecs reject malformed storage; failed
decoding never initializes fresh state. BIGINT milliseconds/versions are written
as decimal strings and decoded without unsafe precision loss. JSONB is validated
as data, never authority. SQL NULL stays distinct from JSON null/omitted fields.
No thresholds, calibration settings or diagnostic meanings are defaulted.

## Database hardening in the disposable fixtures

`alarm-persistence-validation.sql` supplies invoker-security validation helpers:
identifier trimming/control characters, UTF-16 reason length, JSON key/type checks,
finite/safe numeric values, actor snapshot scope, credential-free HTTPS-origin
shape, diagnostic uniqueness, calibration binding and retired-ID arrays.

Draft configuration may remain partial but every present field must be valid.
Historical Approved configuration must be complete. Calibration snapshots must
match their proposal, device, recorded actor, reference and approval timestamp.
SQL actor-origin validation is structural; full WHATWG URL canonicalization
remains a Phase 1 codec responsibility. SQL does not establish verified identity
or cryptographically bind an approval digest to content.

All policy identities, **including Drafts**, are retained: DELETE and TRUNCATE
are rejected. There is no Draft-cleanup capability or delete/recreate reset path.
Approved rows reject UPDATE. Draft-to-Approved UPDATE is rejected for every role.
Only the non-login fixture owner can INSERT synthetic historical Approved records;
this is test setup, not an application approval operation.

Transitions reject UPDATE, DELETE and TRUNCATE. Privilege revocation is backed by
triggers; tests temporarily overgrant destructive privileges to verify the guards
independently, then revoke those grants. Object owners/administrators can change
DDL and are explicitly outside the runtime threat boundary.

## Isolated roles

- `sedad_alarm_migration_owner`: non-login, owns fixture tables/functions/triggers.
- `sedad_alarm_runtime_reader`: direct restricted login, SELECT on four tables.
- `sedad_alarm_runtime_writer`: direct restricted login, SELECT/INSERT on four
  tables, UPDATE on state/incidents, and UPDATE(row_version) on policies solely
  to permit locking reads (`FOR SHARE`). Approved updates are still rejected.

Neither runtime role owns objects, inherits the owner, creates schemas/tables/
temporary tables, alters functions/triggers, creates roles, changes replication
mode, or has policy/history DELETE/TRUNCATE privileges. Functions are SECURITY
INVOKER, with fixed search paths, not privileged write/approval entry points.
Future owner-created functions do not grant PUBLIC execution by default.
No operational roles are created. These fixture-only role names/grants are not
an approved deployment privilege policy.

The full existing `pool_devices` definition is imported as pure metadata from
`lib/db/src/schema/pool-devices.ts`. The test emitter preserves all columns,
types, NOT NULL/default/primary-key properties and fails if unsupported metadata
is introduced. It does not import the DB client or run operational migrations.

## Transactions and replay

The repository uses one connection, scoped advisory locks, bounded timeouts,
CAS writes and rollback/handle invalidation. Policy changes clear old evidence;
observation ordering and complete lifecycle history are validated transactionally.
CHECK/FK/index presence alone does not prove these cross-record rules.

Generic transactions check expected versions first. The separate action operation
authorizes the current caller, locks K, looks up the scoped key and compares its
canonical fingerprint **before** current-version checks. Matching retries return
the original committed transition without writing, even after later changes.
Conflicting reuse fails; revoked access never authorizes replay. Receipt, incident
and state commit together. Unknown COMMIT outcomes are not automatically retried.

## Verification and remaining blockers

Use only the dedicated private PostgreSQL runner for database tests:
`python3 artifacts/api-server/test/run-alarm-postgres-isolated.py`.
The dedicated mapper, persistence and foundation runners remain offline.

Repository/API regressions use the restricted writer. The separate fixture-owner
pool is used only for synthetic seed data and explicit fault/bypass experiments.
Reader tests exercise repository reads and verify write denial. Malformed-driver
fault injection preserves codec/service fail-closed tests now that SQL rejects
those corrupt records before storage.

Operational migration history still overlaps between registered generated SQL
and standalone patches. No applied history is assumed or migration number chosen.
Resolve that separately under explicit read-only authorization before proposing
an additive operational migration and matching Drizzle schema strategy.

Still unapproved/unimplemented: permitting approval and canonical digest binding,
operational roles/installation/wiring, live evaluation, workers/watchdogs,
notifications and hardware integration. Restart tests are reconnections, not a
full server-crash durability experiment. Passing isolated tests does not activate
storage or make the system physically safe.
