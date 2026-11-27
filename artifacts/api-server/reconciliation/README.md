# SEDAD source-only migration-history reconciliation package

**Prepared 2026-11-28. Validated only against synthetic disposable PostgreSQL.
No operational database inspected.**
This is evidence and a proposed procedure, not permission to connect, migrate,
edit a ledger, install alarm storage or activate monitoring. No reconciliation is
automated. Source findings cannot establish what happened in an operational DB.

## Package and source boundary

- `source-history.json`: exact SHA-256, file sizes, journal watermarks and snapshot
  lineage for the reviewed source. Watermarks are strings to preserve precision.
- `inspect-migration-history.psql.sql`: guarded, read-only psql inspection draft.
- This guide: overlap inventory, historical-state decisions and test isolation.
- `inspection_fixtures.py`: synthetic end-state builder from snapshot metadata,
  never a migration-file reader/executor.
- `validate-inspection-isolated.py`: no-argument private PostgreSQL validator.
- `VALIDATION.md`: final 37-scenario results, limits and safety evidence.

All paths in the following source references are workspace-relative. No existing
migration, journal, snapshot, Drizzle schema, operational configuration or test
file was changed. Recheck the manifest before relying on this package if source
changes. The SQL embeds the same four SQL-file hashes; update/review both together.

## 1. Source history actually present

`lib/db/drizzle/meta/_journal.json:4–18` has two entries, no duplicate journal
indices, and increasing `when` values:

| Index | Registered tag | Journal watermark (milliseconds) |
|---|---|---|
| 0 | `0000_records_baseline` | `1792189775868` |
| 1 | `0001_yummy_doctor_strange` | `1794736641963` |

Two SQL files are **not** registered:
`0001_pi_device_associations.sql` and `0002_scoped_access_grants.sql`.
Their numeric filename prefixes do not make them journal entries.

Snapshot `0000_snapshot.json` has eight tables. Snapshot `0001_snapshot.json`
has thirteen and correctly refers to the first snapshot's ID. It adds five
tables (`esp32_telemetry`, `pi_device_associations`, `safety_net_activity`,
`user_access_grants`, `scoped_access_grants`) and `pool_alerts.safety_net_status`.
No baseline table is removed. A valid snapshot chain is not an applied ledger.
There are no registered alarm-table migrations.

### Reader behavior matters

The installed `drizzle-orm` is 0.45.2. Its `migrator.js:12–24` reads **journal
tags**, not every numerically named SQL file, and hashes the full UTF-8 SQL text.
Its `pg-core/dialect.js:44–69`:

1. Defaults to `drizzle.__drizzle_migrations`, unless overridden.
2. Creates its history schema/table before reading records. **Never invoke
   migrate merely to inspect history.**
3. Reads the greatest recorded `created_at` and applies source entries whose
   `folderMillis` is greater than that watermark.
4. Inserts the SQL hash and source journal timestamp. It does not perform a
   complete historical hash/schema audit before proceeding.

Thus `created_at` is not necessarily the time SQL ran. ID gaps alone do not prove
missing migrations; duplicate times/hashes and a future watermark need review.
Marking a newer entry applied can hide older missing work from this reader.

`lib/db/drizzle.config.ts:8–13` supplies schema discovery and credentials but no
explicit history table/schema. No runtime migrator call/configuration was found
in the inspected project paths. **The Publish validation mechanism and actual
ledger location are unknown; its behavior must not be inferred from this ORM.**
`scripts/post-merge.sh:3–4` contains a schema push: do not use that workflow here.

## 2. Complete direct-overlap inventory

### `pi_device_associations`

Standalone: `lib/db/drizzle/0001_pi_device_associations.sql:3–20`.
Registered generated: `lib/db/drizzle/0001_yummy_doctor_strange.sql:17–26,65–67`.

Both define:

- Table and three text columns: `pi_device_id`, `camera_device_id`,
  `safety_net_device_id`, all effectively NOT NULL (the Pi column is the PK).
- Primary key on `pi_device_id`, normally `pi_device_associations_pkey`.
- Unique constraints/backing indexes
  `pi_device_associations_camera_device_id_unique` and
  `pi_device_associations_safety_net_device_id_unique`.
- Three FKs to `pool_devices.id`, named
  `pi_device_associations_pi_device_id_pool_devices_id_fk`,
  `pi_device_associations_camera_device_id_pool_devices_id_fk`,
  `pi_device_associations_safety_net_device_id_pool_devices_id_fk`.
- CHECK `pi_device_associations_distinct_devices`, forbidding the three IDs
  from equalling one another.

The source differences are formatting, qualification and inline versus later FK
creation, not an intentional second table. Their file hashes are different.

### `scoped_access_grants`

Standalone: `lib/db/drizzle/0002_scoped_access_grants.sql:3–14`.
Registered generated: `lib/db/drizzle/0001_yummy_doctor_strange.sql:48–61,69`.

Both define the table and eight columns: `environment`, `issuer`, `clerk_subject`,
`user_id`, `pool_scope`, `approval_reference`, `approved_at`, `revoked_at`.
All except `revoked_at` are NOT NULL; `approved_at` defaults to `now()`.

| Object | Generated name | Standalone expected/default-derived name |
|---|---|---|
| PK on environment/issuer/subject | `scoped_access_grants_environment_issuer_clerk_subject_pk` | `scoped_access_grants_pkey` |
| Unique environment/issuer/user | `scoped_access_grants_environment_issuer_user_unique` | Same explicitly named constraint |
| FK user_id → users.id | `scoped_access_grants_user_id_users_id_fk` | `scoped_access_grants_user_id_fkey` |
| Environment CHECK | `scoped_access_grants_environment_check` | Same expected default name |
| Pool-scope CHECK | `scoped_access_grants_pool_check` | `scoped_access_grants_pool_scope_check` |

Default-derived names are predictions from the SQL, not inspected catalog facts.
Constraint-backed PK/unique indexes overlap too. FK implementation triggers are
consequences of these FKs, not additional independently authored migrations.

The constraints express the same intended key/scope rules, but names and actual
targets/definitions must be compared. Never equate table presence with parity.
No other CREATE TABLE, column addition or explicitly authored index is directly
duplicated between these four SQL files.

### Exact execution-order risks

- Both patches require `pool_devices` or `users` from the baseline. Running them
  before prerequisites can fail with `42P01` (undefined table).
- Baseline → standalone Pi patch → registered generated migration: generated
  `esp32_telemetry` CREATE comes first; the second CREATE then collides with
  `pi_device_associations` (`42P07`, duplicate table).
- Baseline → standalone scoped patch → generated migration: the generated
  telemetry/Pi/activity/legacy-grant CREATEs precede the scoped-grant collision.
- Generated migration → either standalone patch: the standalone CREATE collides
  immediately. Blindly registering either patch introduces another duplicate.
- If push/manual DDL created a schema without matching ledger records, the
  baseline or generated migration can fail on its first pre-existing object:
  their first CREATEs are `app_seed_markers` and `esp32_telemetry`, respectively.
- A script that skips duplicate CREATEs can still collide on repeated constraint/
  index names (`42710`/`42P07`) or `pool_alerts.safety_net_status`
  (`42701`, duplicate column), and can silently omit necessary constraints.
- Unqualified CREATEs/references use search_path. Check for non-public homonyms
  and actual FK targets; do not move or rename objects on inference.
- A transactionally applied batch may roll back all its work; ad-hoc/autocommit
  execution can leave earlier objects committed. The actual runner's transaction
  boundaries are unknown. Schema presence can therefore reflect partial work.

These SQLSTATEs are conditional PostgreSQL failure modes, **not retrieved Publish
errors**. No underlying validation log or failing operational SQL was available.

## 3. Separately authorized inspection procedure

1. Approve a named environment, explicit endpoint/cluster, database, read-only
   login, inspection scope and evidence-handling location. Development and
   production require separate approvals, connections and reports.
2. Verify the target out of band; an environment label or common database name
   does not authenticate a cluster. Do not read/print credentials, embed URLs in
   this package or inherit an unverified operational target.
3. Recompute the seven source-file hashes and compare with `source-history.json`.
   Do not execute imports of the Drizzle configuration or any migration reader.
4. Have an authorized operator use a fresh dedicated, verified explicit connection
   and `psql -X` (no startup SQL), with a read-only login and no pre-existing
   transaction. Coordinate a window without concurrent migrations/DDL; a
   repeatable-read snapshot does not lock the schema against changes. Required script variables are
   `inspection_authorized=true`, `expected_database`, and `target_environment`
   (`development` or `production`). These are acknowledgments, not permissions.
5. First omit both `history_schema` and `history_table`: catalog-only discovery.
   Default-name candidates are listed without reading their rows. Custom ledger
   names require separate confirmation from the actual deployment/migration
   mechanism; absence of a default-name candidate proves nothing.
6. Once the actual ledger is confirmed, provide BOTH its schema and table name.
   Rerun only under the approved read-only scope. The script reads history rows
   only from that selected plain local table, with built-in id/hash/created_at
   columns, schema USAGE/table SELECT and no RLS. Views, foreign/partitioned
   tables, RLS-protected tables and incompatible shapes are reported/skipped.
   Do not elevate to superuser or bypass RLS to make the script pass.
7. Require complete output, final `ROLLBACK`, the final
   `Read-only inspection finished. No reconciliation, migration or storage activation was performed.`
   marker, and `ELIGIBLE_FOR_SELECTED_READ`, not just exit status.
   PostgreSQL 16 `\quit` has no exit-code argument: a preflight refusal can return
   zero but never emits the completion marker. The validator treats it as refused,
   not as a completed inspection.
   Check the explicit record count; an eligible empty ledger is different from
   a skipped/inaccessible/unselected ledger. Permission errors/timeouts mean
   incomplete evidence, not missing objects or an unmigrated database.
8. Compare hash **and** watermark per registered entry, all source-required
   columns/types/nullability/defaults, constraint definitions/validation/targets,
   index validity and trigger definitions. Compare semantic structure as well
   as names; whitespace and deparser qualification are not schema differences.
   Check every baseline object, not only the overlapping two tables.
9. Keep metadata outputs confidential: definitions/defaults/role names may reveal
   configuration. Review/redact before sharing. No application records, user
   identities, grants' row contents, telemetry or secrets are requested.
10. Stop and classify the state below. Any repair, schema change, ledger change,
    operational migration, backup/data scan or storage activation needs a
    separate reviewed plan and authorization. This script never repairs.

The script uses a read-only repeatable-read transaction, fixed catalog search
path, bounded statement/lock/idle timeouts, qualified catalogs, safely quoted
dynamic SELECTs and a final ROLLBACK. It has no DDL/DML, temp objects, DO blocks,
functions, exports, connection commands or application-table SELECTs.
It was executed and syntax-tested on PostgreSQL 16.10 in private disposable
clusters only. Runtime isolation/timeouts, final ROLLBACK and unchanged logical
database state were checked. Forced query errors exit under ON_ERROR_STOP and
roll back automatically on connection closure, rather than reaching the explicit
final ROLLBACK/marker. See `VALIDATION.md`; other server/client versions remain
unverified. The validator is the only executable entry point authorized by this
validation phase:

```sh
python3 -B artifacts/api-server/reconciliation/validate-inspection-isolated.py
```

It accepts no target arguments, ignores inherited database configuration, creates
and removes its own private cluster, and does not read/execute migration SQL.
Synthetic ledger rows are created only during fixture initialization. Every
inspection leaves those rows unchanged. Never substitute an operational target.

### Minimum inspection privileges

Schema USAGE and SELECT on the confirmed history table plus ordinary catalog
visibility. No application-table SELECT, DML, CREATE, migration-owner membership,
superuser, replication or RLS-bypass rights are required. Custom mechanisms that
need other metadata/privileges require a revised approved inspection, not an
automatic fallback. The script intentionally does not use `pg_authid`, scan
secrets/configuration tables, execute user functions or inspect data validity.

## 4. Historical-state decision matrix

| Evidence after authorized inspection | Classification / safe decision |
|---|---|
| Empty/missing ledger and no expected objects | Possibly new DB, not proven: confirm target, schema/search_path, custom history and permissions. Only then propose canonical initialization separately. |
| Baseline exact hash/watermark and complete baseline objects; no generated objects | Candidate canonical baseline. Rehearse registered next migration in disposable fixtures before a separately approved operational proposal. |
| Baseline plus standalone Pi and/or scoped-grant structures; generated ledger entry absent | Mixed/manual branch. Do NOT run the bundled generated migration. Compare every remaining generated object and constraint, then design a reviewed forward reconciliation and baseline-adoption strategy. No automatic ledger stamping. |
| Exact two registered pairs and complete matching schema | Source-consistent candidate, not execution proof. Leave history untouched; propose future additive changes only after deployment mechanism confirmation. |
| Matching schema but no ledger, unknown hashes or alternate timestamps | Push/manual/alternate-runner history is possible. Obtain deployment evidence and design an explicit adoption baseline; schema similarity is insufficient to invent applied records. |
| Registered pair exists but objects/constraints/column/index are missing or divergent | Drift/partial/false baseline. Stop migration and storage activation. Design a targeted forward repair after data-preservation and validation requirements are reviewed. Do not edit old SQL to disguise drift. |
| Some generated objects present without matching ledger | Possible partial/autocommit application or push. Inventory ALL objects, including telemetry and existing grants. Rehearse an additive object-by-object repair; no DROP/recreate or blind IF NOT EXISTS. |
| Duplicate hashes/timestamps, unknown later rows, later watermark, or newer schema | Unknown/divergent branch. Recover corresponding immutable source/deployment evidence before deciding any next migration; never delete rows or lower/raise timestamps to force replay/skip. |
| Missing permissions, RLS, wrong ledger shape, custom ledger not located, wrong schema, failed/incomplete report | Insufficient evidence. Resolve inspection scope/access with authorization; do not classify as empty/unapplied. |

Preserve applied SQL bytes, journal/snapshot lineage, existing data, manual alerts,
owner grants and device associations. Do not renumber files, rewrite old hashes,
insert/delete migration records or generate a new migration number in this phase.
Structural parity cannot certify existing data satisfies future NOT VALID checks,
uniqueness or FKs; any required data validation is a separate authorized task.

## 5. The 12 withheld tests: actual dependency versus runner coupling

`artifacts/api-server/test/run-device-scoping.py:47–60` creates its own test DB,
executes baseline/Pi/scoped migration files, then launches the test bundle.
**All 12 currently depend on that migration-based setup, but none asserts that
migration files ran or that a ledger was updated.** The suite is primarily a real
HTTP/repository/constraint/transaction suite, not a migration-history test.

Ten tests are in `test/sensor-device-scoping.test.mjs`; two are registered by its
line 45 call to `test/publication-db-cases.ts`.

| Test/reference | Required behavior / fixture dependency |
|---|---|
| Real POST changes only assigned targets (`sensor-device-scoping:64`) | Real endpoint/repository, Pi/device association, reading/device tables and bound synthetic credentials. |
| Invalid/missing credentials and mismatched Pi do not mutate (`:84`) | Same real persistence; assertions compare stored before/after values. |
| Unassigned authenticated Pi returns 409 (`:98`) | Missing association row, registered Pi, no writes. |
| Non-Pi identity denied (`:108`) | Real device type lookup and unchanged DB. |
| Incorrect association types rejected (`:116`) | Existing links/type checks before transaction writes. |
| Missing/reused/self-associated targets rejected (`:125`) | Actual PostgreSQL FKs, two unique constraints and distinct-ID CHECK. A permissive/mock fixture would invalidate this test. |
| Repository rejects trusted identity mismatch (`:137`) | Actual repository and zero stored readings. |
| Reading edit is scoped (`:143`) | Actual reading/device-group update semantics. |
| Unassigned historical edit rolls back (`:154`) | Actual DB rollback and saved reading/device equality. |
| Target write failure rolls back all writes (`:165`) | Real owner-installed synthetic failure trigger; exact row snapshots. |
| Issuer/environment isolation (`publication-db-cases:9`) | Users, scoped grants and intentionally minimal legacy grant fixture; fake issuers/public test keys, not real authentication. |
| Production record reads never seed (`publication-db-cases:49`) | Baseline record tables, seed marker behavior and alert schema including nullable safety_net_status. No operational production target. |

All twelve can retain their original purpose under a new **fixture-only disposable
runner**, without executing migration files:

1. Reuse the alarm runner's safety pattern, not its alarm tables: private temporary
   HOME/data/socket, no TCP, no inherited DB/PG/Clerk/device/preload settings,
   no external target arguments and no operational fallback. Validate the
   runner-created target before importing application modules.
2. Build a separate complete test schema from pure source definitions (baseline
   record tables, Pi associations, users/scoped grants) plus an explicitly
   versioned historical legacy-grant fixture. Preserve PK/FK/UNIQUE/CHECK/default/
   nullability semantics and required column/constraint naming; fail closed on
   unsupported metadata. Do not strip constraints to make setup pass.
3. Preserve the existing publication cases' intent. They currently execute
   `CREATE TABLE IF NOT EXISTS user_access_grants` and `ALTER TABLE pool_alerts
   ADD COLUMN IF NOT EXISTS safety_net_status` internally. Either let those
   explicitly test-owned setup statements remain within the disposable cluster,
   or relocate their equivalent schema setup to the private fixture under a
   separately reviewed test-only refactor. Do not mistake either for a schema
   readiness/migration replay assertion or silently switch the legacy grant
   fixture to a stricter modern schema without adapting its synthetic inserts.
4. Keep the actual application/routes/repository and PostgreSQL constraint/
   transaction assertions. No mocked database or real device/network target.
   Only loopback HTTP to the test-owned API and synthetic records are needed.
   Owner-only failure-trigger setup stays separate from runtime operations.
5. Retain all 12 assertions; add fixture fidelity and target-isolation checks.
   Run only after authorization for that fixture-only implementation/execution.
   If migration replay itself needs coverage, keep it as a separately approved
   migration suite; fixture tests cannot replace that purpose.

This package does not implement/change the runner or run any of these tests.

## 6. Unresolved blockers and recommendation

Unknown: actual history location/mechanism, applied records, executed file versions,
transaction boundaries, operational schema/data drift, metadata access and the
original Publish error/SQLSTATE. The source-only overlap is confirmed; an actual
database failure cause is not.

Synthetic inspection validation is complete; it is not operational authorization.
Independently approve a fixture-only device-scoping
runner refactor to unblock the twelve behavioral regressions without migrations.
Then separately authorize catalog/history inspection per named environment before
any operational reconciliation design. Do not combine these approvals with migration
installation, alarm storage activation, policy approval or monitoring enablement.
`ALARM_STORAGE_NOT_CONFIGURED` and Disabled / Unknown remain unchanged.
