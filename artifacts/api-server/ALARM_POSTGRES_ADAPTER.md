# Unregistered alarm PostgreSQL adapter

## Scope

This is storage implementation only. Nothing imports it from application startup,
telemetry routes, workers, notifications or hardware modules. The existing
foundation remains disabled / Unknown. No operational schema, journal, grant,
device association, manual alert or application UI is changed.

The adapter accepts an injected pool with the structural node-postgres interface.
It constructs no connection, imports no driver, reads no environment and never
falls back to an operational connection URL. Generic callers are responsible for
obtaining an authorized RuleContext and enforcing request authorization. The new
incident-action operation additionally requires its own current-request authorizer
on every invocation. A decoded JSONB actor is history, not verified authority.

## Implementation

- `src/repositories/alarms/postgres-alarm-repository.ts`: scoped policy/incident
  queries, keyset pagination, rule and policy transactions, draft insertion.
- `src/repositories/alarms/postgres-alarm-validation.ts`: cross-record validation,
  expected versions, lineage, ordering, incident history and write variants.
- Existing Phase 1 interfaces, codecs and row mappers are unchanged.

All statements bind values as parameters. SQL identifiers come from fixed internal
column/table lists. Dedicated SELECT projections preserve BIGINT text, rather than
rounding via JSON aggregation. Reads use a read-only repeatable-read transaction;
pagination is scoped and corrupt anchors fail decoding. A technical page-size cap
of 100 prevents unbounded API pages; no safety thresholds or diagnostic mappings
are supplied.

## Transaction guarantees and limitations

One connection is acquired per operation. The transaction sets local lock,
statement and idle timeouts, then obtains a signed SHA-256-derived 64-bit advisory
transaction lock over the versioned namespace and complete K. Cooperating rule
and policy transactions share this lock, including missing-state bootstrap.
Hash collisions only serialize unrelated work; SQL scope is always checked.

Rule transactions hydrate state/incident in one scoped query, validate history,
and enforce expected existence, state version and lifecycle version BEFORE their
callback. An existing state also has a row lock. No placeholder row is created.
Bootstrap writes version zero, subsequent writes increment by one; one atomic CAS
batch is allowed per generic callback. These are storage choices, not activation.

Writes validate the three AtomicRuleWrite variants and full prior history.
State-only cannot replace/drop/change the latest incident. Ordinary incident
updates cannot change lifecycle metadata. Transitions append the exact next edge,
preserve prior closed records, and enforce actor/observation evidence shape.
System transitions require a new ordered observation; a replayed cursor cannot
accumulate counters. Conservative clearing to Unknown is permitted without
inventing a sample. User actions do not advance observation cursors.

Policy identity includes ID and revision; rollback and retired-ID reuse fail.
Action and observation watermarks, recording times and storage timestamps cannot
move backwards. Recovery cannot silently resolve another policy revision.
Affected-row checks enforce state/incident CAS; a final hydrated comparison and
history validation run before commit. Exceptions, swallowed method errors,
outstanding unawaited operations, invalid versions and SQL failures roll back.
Handles are invalidated before commit/rollback and reject later method calls.

No callback is automatically retried. SQL errors are sanitized. A lost COMMIT
response produces COMMIT_OUTCOME_UNKNOWN and destroys that connection: the adapter
does not claim rollback undid a possibly committed write.

The full operation deadline covers callback work; acquisition has a separate
deadline, and setup/finish statements use PostgreSQL statement/lock bounds.
The injected pool must not independently retry writes. Advisory serialization
assumes all application writers use this adapter; administrators can bypass it.
This is not protection against arbitrary SQL/schema administrators.

## Idempotency: explicit boundary

Committed action keys/fingerprints can be read with `findActionTransition`.
The generic write rejects an already committed scoped key, whether its fingerprint
matches or differs. Primary/unique constraints are additional backstops. Stale
expected versions still fail BEFORE the generic callback, unchanged from Phase 1.

`executeIncidentAction` is a SEPARATE operation. Its trusted injected
`authorizeIncidentAction` must resolve the current verified identity and authorize
the scoped incident/action on every invocation, including replays. Absent, denied,
malformed or failed authorization cannot acquire a connection. No role is assigned
permissions here. Request JSON cannot supply actor, time or transition identity.
The authorizer checks access and action permissions, not current lifecycle or
expected versions; otherwise it could incorrectly deny an authorized historical
receipt after the incident changes.

After authorization it acquires the same rule advisory lock, looks up the committed
key in `(environment,pool_scope,device_id,rule_key,incident_id,idempotency_key)`,
and compares a versioned canonical SHA-256 fingerprint BEFORE reading current
state or checking expected versions. The hash binds scope, incident, key, action,
exact reason, both expected versions and the trusted actor's environment, issuer,
subject, internal user ID and role. Property order does not affect it. A role/
identity change or different expected versions deliberately conflicts.

The immutable append-only `StoredTransition` is the complete v1 receipt, including
its original ID, actor, time, result version and key/fingerprint. It is inserted in
the same transaction as incident/state CAS updates; no fifth table or schema change
is needed. Replays return that original receipt, not a current incident snapshot.
They never call the clock, regenerate IDs or perform data writes. Conflicting
fingerprints reject. A matching receipt survives later lifecycle/state changes.
This does not authorize replay after access is revoked.

Without a matching receipt, existing versions and lifecycle rules apply. Distinct
keys cannot create acknowledgment self-transitions. COMMIT uncertainty is still
reported without automatic retry: the caller may retry the EXACT request/key,
which rechecks authorization and returns a receipt if the commit succeeded.
This relies on the existing append-only/unique protections and trusted writers,
not on protection against a database/schema administrator.

Incident services/API and mobile integration now exist separately. No operational
adapter instance is registered and action permissions remain denied by default.
Generic transactions retain their original expected-version-first behavior.

## Actor/approval boundary

Draft insertion requires a trusted injected request-bound `verifyActor` returning
literal true. Its absence denies insertion; a caller cannot gain trust from a
role name or stored actor snapshot. Creation provenance is copied from that
verified actor, and creation time comes from injected `now`, not the DTO's claims.
The application has no operational adapter instance. The incident-service boundary
derives identity from verified access; tests inject synthetic verified contexts.

`approveDraft` consults the injected authorizer only after actor verification, but
always denies. The preserved Phase 1 ApprovalCapability type contains ONLY
`allowed:false`. A real permitting path would require separately approved contract
and content-digest/provenance work; an untyped `{allowed:true}` cannot enable it.
Synthetic Approved history in tests is seeded directly into the owned disposable
database, not approved by the adapter and not operational policy.

## Isolated verification commands

```
python3 artifacts/api-server/test/run-alarm-postgres-isolated.py
node artifacts/api-server/test/run-alarm-postgres-offline.mjs
node artifacts/api-server/test/run-alarm-persistence-offline.mjs
node artifacts/api-server/test/run-alarm-foundation.mjs
```

Only the first command starts PostgreSQL. It rejects arguments, creates a unique
private temporary root, sanitizes child environments by allowlist, uses temporary
HOME and no PG/service/credential/preload inheritance, and starts its OWN cluster
with TCP disabled and a private Unix socket. The default `postgres` database is
inside this new cluster; no existing/shared cluster is used. Test configuration is
generated internally, exact-key validated, and has no URL/password or external
target option. Missing configuration fails without fallback.

The prerequisite is emitted from the complete source-defined `pool_devices`
Drizzle metadata, preserving columns, types, nullability, defaults and primary key.
Unsupported future constraints fail preparation rather than being silently omitted.
The four-table provisional fixture and its validation helpers are applied ONLY to
this new cluster. This does not establish parity with any operational database or
resolve operational migration-history overlap.

The non-login `sedad_alarm_migration_owner` owns fixture objects. Direct restricted
reader/writer logins have no ownership or owner membership. Repository/API writes
run through the writer, including reconnect and lost-COMMIT tests. The separate
owner pool is for synthetic seeding and deliberate fault/bypass experiments only.
The reader exercises the same repository read path with SELECT-only table rights.

The writer has SELECT/INSERT on alarm tables, UPDATE on state/incidents and
UPDATE(row_version) on policies because PostgreSQL FOR SHARE requires an UPDATE
privilege. It cannot update configuration/approval fields. Policy INSERT guards
reject Approved records from runtime roles; every Draft promotion is denied.
Only the fixture owner can seed historical Approved records. No permitting
application approval path or operational role has been added.

Draft and Approved policy identities are retained: DELETE/TRUNCATE are denied.
Approved UPDATE and history UPDATE/DELETE/TRUNCATE are protected by triggers.
Dedicated tests prove guards still hold when destructive rights are accidentally
granted, then restore the restricted grants. Runtime schema/trigger/function
alteration, owner-role assumption and replication-mode bypass are denied.

SQL helpers enforce critical identifier/text, reason UTF-16 length, actor/JSON
structure, finite numbers, diagnostic arrays, calibration binding and retired-ID
rules. Helpers use invoker security and fixed search paths, not privileged writes.
Full WHATWG URL canonicalization, current authorization, approval digest binding,
cross-record history/ordering and cooperating-writer serialization are not replaced
by SQL checks. Administrators with DDL/ownership remain outside these protections.

Synthetic test writes COMMIT to prove cross-connection persistence, locking and
rollback behavior. They are removed by stopping/deleting the entire owned cluster,
not by accessing any operational database. Normal failures and SIGTERM clean up;
SIGKILL/host loss can leave a private temporary cluster requiring operator cleanup.
No generic release, completion, migration, post-merge or application-start command
is called. This runner is not an OS sandbox.

The preparer runs an isolated no-emit TypeScript check, including compatibility
between node-postgres Pool and the injected interface, then builds only the focused
test graph. No workspace build, tsbuildinfo or generated operational schema occurs.

## Still outside the demonstrated scope

Positive policy approval and its canonical content binding; operational storage
registration and operational privilege approval; telemetry workers/watchdogs;
notification delivery; hardware/AI; deployment and operational migrations.
Authenticated receipt replay and service/API integration ARE implemented and
covered using synthetic verified contexts and restricted database logins.
Reconnect tests exercise a new pool/repository, not a PostgreSQL server crash.
The lost-COMMIT test injects a lost reply AFTER a real local COMMIT; it is not
a physical network-partition or process-kill experiment.

The SQL and role grants remain disposable fixtures, not an approved operational
migration/role policy. Migration-history reconciliation and a schema-management
strategy are still required before operational promotion. Full codec equivalence,
administrator-proof security and crash-durability claims are not made. Storage
tests do not enable monitoring, remove ALARM_STORAGE_NOT_CONFIGURED, or make the
application production-ready.
