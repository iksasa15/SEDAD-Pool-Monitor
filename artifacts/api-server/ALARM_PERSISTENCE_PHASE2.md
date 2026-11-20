# Phase 2: provisional offline persistence increment

## Status and authority

Source preparation only. The SQL fixture is PROVISIONAL and UNEXECUTED.
Neither its presence nor a passing future offline test approves the SQL design,
database use, policy approval, migration registration or monitoring activation.
No adapter, connection, transaction, write operation or user-action service exists
in this increment. Phase 1 remains unchanged; monitoring stays disabled / Unknown.

## Files and discovery boundary

The seven-file increment consists of this document, the standalone
`test/fixtures/alarm-persistence-v1.sql`, `postgres-types.ts` and
`postgres-row-mappers.ts` under `src/repositories/alarms/`, and three test/runner
files under `test/` named `alarm-postgres-mappers-offline.test.mjs`,
`alarm-postgres-boundaries-offline.test.mjs` and `run-alarm-postgres-offline.mjs`.

Operational Drizzle configuration selects `lib/db/src/schema/index.ts`.
No new file is exported there, placed under that schema tree, or placed in the
operational migration directory. Future Drizzle alarm declarations must remain
under the API's private repository tree until separately approved.
The fixture is not imported, executed, or scanned by the new runner.

WARNING: `scripts/post-merge.sh` contains a database push command. Do not execute
that script or initiate a merge workflow for this increment. No package,
configuration, journal, snapshot, operational schema or existing file is changed.

## Exact provisional mapping contract

- K = environment + fixed pool scope + device ID + rule key. Every read/write
  mapper requires an explicit expected RuleContext and delegates scope checking
  to the Phase 1 codec. The mapper does not authorize that context.
- Dedicated SELECT projections must include exactly their named columns.
  Missing columns, accessors, symbols, extras and unknown shapes are errors.
  No missing row becomes a new state. SQL absence must be handled separately by
  a future repository, never inferred from a failed mapper.
- All `_ms` columns are BIGINT epoch milliseconds. Reads accept canonical integer
  strings, bigint or safe integer numbers; no Date/ISO guessing for BIGINT rows.
  Writes validate the complete DTO first and emit canonical decimal strings.
  DTO timestamp input forms are precisely those accepted by the Phase 1 codec.
  No driver timestamp parser can discard microseconds on this storage path.
- SMALLINT schema_version stays numeric; it is not coerced from text.
- Draft decoding and historical approval decoding are separate functions.
  Neither checks current eligibility, grants approval, recomputes a digest,
  creates a verified actor, or enables evaluation.
- JSONB must arrive as parsed JSON, not stringified JSON or a fallback `{}`.
  Draft omitted properties stay omitted. SQL NULL approval/calibration columns
  stay NULL; contradictory or partially populated approval fields are rejected.
  Writes return detached/frozen JSON values suitable for future parameterization,
  not SQL literals or serialized query text.
- Stored actors are snapshots only. No mapper exports VerifiedActorProvenance.
- Retired policy IDs retain order. The rule key is derived using Phase 1's
  JSON array identity, not stored or accepted from an untrusted separate column.
- State hydration requires an explicit incident row or null; missing, extra,
  wrong-context or mismatched incident joins fail. Read consistency and correct
  JOIN predicates remain future repository responsibilities.
- PostgreSQL UTF8 cannot preserve NUL or unpaired UTF-16 surrogates. Mappers
  explicitly reject them in both directions, including nested JSON strings/keys.
  They do not silently replace characters or introduce identifier length caps.
- Failures are explicit DecodeResult errors; arbitrary input/exception text is
  never included. Decoding does not repair or normalize malformed data.

## Provisional SQL limitations and decisions still open

The fixture is a review draft for exactly four tables, not an approved or tested
migration. It deliberately does not pretend to implement every codec invariant:

1. JSONB object checks do not validate full policy/calibration/actor semantics.
   Issuer validity, exact nested keys and historical approval semantics require
   codecs; additional SQL helpers need separate review.
2. Text/array validation, ECMAScript whitespace, UTF-16 reason lengths, retired-ID
   uniqueness and JSON scalar restrictions are not yet fully mirrored by SQL.
3. Resource/identifier limits, pagination limits, runtime role/privileges and
   Draft deletion policy remain undecided. No role grants are invented.
4. Bootstrap row version/increment rules, lock identity/order, timeout bounds,
   clock-regression behavior and commit-uncertainty handling need approval.
5. Digest shape does not bind approval to content. Canonical digest generation,
   verification and approval authority are NOT implemented; approval stays denied.
6. Cross-record lineage, complete transition history, observation ordering,
   compare-and-swap, trigger coverage and atomicity require future transactions
   and isolated database tests. CHECK/FK/index presence is not proof of these.
7. Approved-policy update and transition mutation protections are proposed in SQL.
   DELETE policy for policies and runtime restrictions on incidents/state, and
   administrative bypass limitations, still require review.
8. Existing pool_devices has no environment/pool columns. The device FK proves
   existence only, not authorization, device type or pool assignment. The fixed
   pool scope remains explicit; no pool table or device ownership is invented.
9. Existing source migration-history overlap remains unresolved. No migration
   number is selected and no applied migration history is assumed.
10. Actual PostgreSQL/driver behavior, FK/collation compatibility and all SQL
    syntax/constraints/triggers remain UNTESTED. No schema parity claim is made.

Changing provisional column names/types later requires coordinated changes to
these new mappers/fixtures, not changes to the Phase 1 persistence contracts.

## Deferred separate idempotent action flow (not implemented)

Generic repository transactions retain expected-version checks BEFORE callbacks.
The future separate action operation must use the same private transaction
executor, not invoke/nest the generic method:

1. Verify current caller authorization, begin, acquire K lock, load/decode records.
2. Compute the canonical request fingerprint from scoped action, reason, trusted
   actor identity and original expected versions, excluding secrets/new times.
3. Look up (K, incident ID, idempotency key) BEFORE rejecting stale expectations.
4. Same key/fingerprint: return immutable committed transition receipt, no write.
   Same key/different fingerprint: conflict. Replay still requires authorization.
5. No match: enforce expected versions, then lifecycle applicability and atomicity.
6. Do not invent acknowledgment self-transitions or replay generic callback values.

Canonicalization, receipt types, actor construction, persistence-window handling
and new-key repeated-action semantics require approval before implementation.

## Offline runner (prepared, not executed in this increment)

Future explicit command:
`node artifacts/api-server/test/run-alarm-postgres-offline.mjs`

It bundles only allowlisted pure sources/new synthetic tests, blocks unexpected
dependencies, uses sanitized child environments and temporary HOME/output, and
runs an isolated no-emit typecheck without workspace project references. Tests
read selected source files for boundary assertions; they do not run those files.
SQL is inspected as text only. No database driver or connection is permitted.
This is a capability-limited test graph, NOT an OS sandbox. No test results are
claimed until separate authorization to execute the runner.

## Future disposable PostgreSQL runner (not created)

Use an allowlisted environment, never copy inherited DB/PG/service/TLS variables,
Clerk/device credentials, dotenv state or preload options. Temporary HOME and
`psql -X` prevent ambient user files. Create a private unique data/socket directory,
disable TCP, construct socket-only connection parameters internally, and refuse
all supplied URLs/hosts/targets. Validate generated role/database/socket identity.
Only synthetic fixtures and an injected test client are allowed. Cleanup stops
only the owned cluster and removes only its temporary root; hard termination may
leave a private directory that is never treated as success. Execution needs
separate approval; operational DATABASE_URL is never a fallback.
