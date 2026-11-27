# Disposable-only inspection validation

**Final result: 37 scenarios passed on PostgreSQL/psql 16.10.**
Command:

```sh
python3 -B artifacts/api-server/reconciliation/validate-inspection-isolated.py
```

This result concerns synthetic end states, not any operational migration history,
Publish error, production readiness, alarm-storage approval or monitoring status.
No migration SQL file, migrator, push, journal update or withheld test was run.
No operational database or credentials were accessed.

## Isolation and unchanged-state evidence

- No target arguments accepted. Tools must already exist; no installation or
  external fallback. The runner constructs a new environment from PATH, private
  HOME and fixed locale only; no inherited PG/DB credentials, service files,
  application secrets, client startup SQL or preload environment is forwarded.
- Temporary root/socket permissions 0700; newly initialized owned data directory;
  empty `listen_addresses`, host authentication rejected, explicit private Unix
  socket and owned database names. Socket-only identity is queried before setup.
- The inspector uses `sedad_history_inspector`: LOGIN, NOSUPERUSER, NOINHERIT,
  NOCREATEDB, NOCREATEROLE, NOREPLICATION, NOBYPASSRLS, default read-only. It
  receives schema USAGE and history SELECT only, not application-data privileges.
- Initial fixture DDL and synthetic rows are created by the local bootstrap role
  **before** each baseline fingerprint. Source snapshots are read as metadata to
  construct selected end states; no SQL migration is replayed. No existing or
  observed migration ledger is imported, repaired or modified.
- Before/after logical fingerprints cover pg_dump schemas, definitions, grants,
  indexes, constraints, sequences and rows plus inspector role attributes/config.
  Only pg_dump's random client `restrict`/`unrestrict` key lines are normalized.
  Fingerprints match after every completed/refused inspection; timeout runs match
  the baseline after releasing the fixture-owned lock.
- Backend logs are checked for read/transaction-control commands only. The log
  checker removes quoted text/identifiers before classifying apparent SQL words;
  quoted names are not mistaken for executed DDL.
- For all 52 completed inspections, the actual runtime reports read-only,
  repeatable-read, statement timeout 10s, lock timeout 1s, idle transaction timeout
  60s. The final backend command and command tag are explicitly ROLLBACK.
- All 26 normal cases run twice with byte-identical output. Eight refused
  invocations never emit the completion marker. Four stop before opening a
  transaction; four explicitly ROLLBACK after the target/selection guard.
- Two forced lock timeouts return SQLSTATE **55P03** at approximately one second.
  ON_ERROR_STOP exits psql; the backend disconnects and rolls back automatically.
  These intentionally incomplete runs do **not** reach the explicit final
  ROLLBACK command or completion marker. No live inspector backend remains.
- Statement/idle timeout values are verified from runtime and logs; separate
  10-second statement and 60-second idle expirations were not deliberately waited
  out. Each inspector subprocess also has a 20-second outer deadline.
- Each run stops its owned PostgreSQL server and removes the temporary cluster.
  No result is based on comparing PostgreSQL physical files/statistics: read-only
  queries naturally change logs and statistics. The unchanged-state claim is
  persistent logical schema/data/privilege state.

## Final scenario results

All rows below passed. Cases 1–26 each produced two identical completed reports.

| # | Synthetic scenario | Confirmed report/assertion |
|---|---|---|
| 1 | No ledger or expected source objects | Selected relation absent; expected public objects absent, no invented ledger rows |
| 2 | Baseline objects without ledger | Objects present independently of ledger absence |
| 3 | Empty eligible ledger | Explicit zero record count; not confused with skipped access |
| 4 | Both registered entries and full current schema shapes | Two exact hash/watermark pairs; per-source coverage 1/1 |
| 5 | Standalone overlapping end states, no ledger | Pi/scoped tables and standalone FK names present; telemetry table absent |
| 6 | Synthetic ledger with standalone patch hashes | Two `STANDALONE_SOURCE_HASH_NOT_REGISTERED` rows |
| 7 | Duplicate registered records | Repeated hashes/watermarks and per-source exact-pair count 2 |
| 8 | Unexpected hash at known watermark | `KNOWN_WATERMARK_WITH_DIFFERENT_HASH` |
| 9 | Unknown newer history | `UNKNOWN_SOURCE_HISTORY` and newer-watermark flag |
| 10 | BIGINT maximum watermark | Exact textual `9223372036854775807`, no numeric precision loss |
| 11 | Known hash with NULL watermark | Not an exact registered pair; baseline coverage 0 |
| 12 | Known hash with altered watermark | `SOURCE_HASH_WITH_DIFFERENT_WATERMARK` |
| 13 | Baseline-only history, complete current objects | Later registered-source coverage 0 despite existing objects |
| 14 | Generated entry only, baseline objects | Baseline coverage 0; telemetry table absent |
| 15 | Both entries but missing telemetry table | Exact pairs do not conceal missing object |
| 16 | Renamed Pi-association table | Original expected name absent; no claim of deletion or proven rename |
| 17 | pool_devices moved to another schema | Absent in public; found under archived schema; FK definitions retain actual targets |
| 18 | Default ledger discovered but unselected | `DISCOVERY_ONLY_NOT_SELECTED`; no history rows read |
| 19 | Custom ledger unselected | Metadata-only result; does not claim all possible ledgers are absent |
| 20 | Missing history SELECT permission | `INSUFFICIENT_PRIVILEGE`, not empty-history count |
| 21 | Missing history schema USAGE | `INSUFFICIENT_PRIVILEGE`, no row fetch |
| 22 | RLS-enabled ledger | `RLS_REQUIRES_MANUAL_REVIEW`, no bypass |
| 23 | Unexpected ledger column types | `UNEXPECTED_COLUMN_SHAPE`, no row fetch |
| 24 | View presented as ledger | `NOT_A_PLAIN_LOCAL_TABLE` |
| 25 | Partitioned ledger | `NOT_A_PLAIN_LOCAL_TABLE` |
| 26 | Quoted schema/table names containing SQL-looking text | Correct selected read, two exact pairs, no injection or object loss |
| 27 | Missing authorization acknowledgment | Explicit preflight refusal |
| 28 | False authorization acknowledgment | Explicit preflight refusal |
| 29 | Missing expected database | Explicit preflight refusal |
| 30 | Missing environment label | Explicit preflight refusal |
| 31 | Wrong database name | Guard refusal and ROLLBACK |
| 32 | Invalid environment label | Guard refusal and ROLLBACK |
| 33 | History table without schema selection | Guard refusal and ROLLBACK |
| 34 | History schema without table selection | Guard refusal and ROLLBACK |
| 35 | Ledger blocked by a fixture-owned exclusive lock | Two bounded 55P03 failures, automatic rollback, persistent state unchanged |
| 36 | External target argument to validator | Rejected before starting a cluster/connecting; no DNS/network target used |
| 37 | Direct application-row read using inspector login | Permission denied, SQLSTATE **42501**, sentinel not returned |

Final full run: **52 completed inspections, 8 preflight refusals, 2 forced
timeouts**, plus the external-target and application-permission probes.

## Corrections found during validation

1. PostgreSQL 16 ignores the unsupported argument in `\quit 3`, warns and returns
   zero. Replaced it with portable `\quit`. Completion requires exit success
   **and** the final ROLLBACK/completion marker; zero status alone is not success.
   Keeping acknowledgment failures entirely client-side avoids running SQL before
   that acknowledgment. The validator checks explicit refusal versus completion.
2. Added runtime isolation/timeout fields so the report demonstrates actual
   settings instead of relying only on source assertions.
3. Added one coverage row per registered source entry. A zero or duplicate exact
   pair count is now explicit, rather than requiring inference from the last
   watermark or manually noticing an absent row.
4. The initial harness incorrectly flagged SQL-looking text inside quoted
   identifiers as a write because comment removal happened before quote removal.
   Fixed the harness lexer order; the quoted-identifier scenario then passed
   with unchanged database fingerprints. This was not an inspector write.

## Confirmed findings versus conditional risks

Ledger hashes/timestamps and catalog presence/definitions are observations of
the selected **synthetic** database only. Exact hash/watermark pairs do not prove
SQL actually executed; object presence does not prove a migration was recorded.
The fixture builder intentionally constructs contradictory states to prove that
the report preserves both facts rather than declaring readiness.

Duplicate-table/constraint/column SQLSTATEs in README remain **conditional
execution-order risks**. No migration was executed to reproduce those failures.
The only deliberately induced SQLSTATEs here are 55P03 and 42501.

An absent original name does not establish whether an object was deleted,
renamed or never created. Broader operational rename discovery remains outside
this bounded inspection. A custom ledger cannot be inferred absent merely from
default-name discovery.

**Verdict:** validated for the tested PostgreSQL/psql 16.10 synthetic scenarios.
No operational inspection is authorized by this result. Actual history location,
deployment mechanism, applied records/schema drift and original Publish error
remain unknown. The 12 withheld tests were not run; storage and monitoring were
not enabled.
