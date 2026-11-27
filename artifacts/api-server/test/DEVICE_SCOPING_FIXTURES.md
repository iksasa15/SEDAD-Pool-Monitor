# Fixture-only device-scoping and publication regressions

## Result

The twelve original regressions pass with real PostgreSQL, HTTP handlers and
repositories, without executing any migration file. Four additional isolation
checks pass. Run:

```sh
python3 -B artifacts/api-server/test/run-device-scoping.py
```

There is no external-target option or operational fallback. No migration, journal,
snapshot, schema source, application source or package script was changed.

## Fixture fidelity

`device-scoping-fixture.mjs` imports only the pure Drizzle schema barrel, not the
database entry point. It emits complete definitions for these ten current models:

- app_seed_markers
- emergency_contacts
- family_members
- notification_preferences
- pool_alerts (including nullable safety_net_status)
- pool_devices
- pool_sensor_readings
- users
- pi_device_associations
- scoped_access_grants

Column types, nullability, defaults, primary/composite keys, unique constraints,
CHECK expressions, foreign-key columns/targets and update/delete actions come
directly from the source definitions. Creation happens only in the owned test
database. Catalog checks verify columns/default presence/nullability and the exact
validated constraint names/types. Unsupported generated/default functions,
indexes, policies, RLS, types and UNIQUE null semantics abort rather than being
silently omitted.

An eleventh table, user_access_grants, is an explicitly historical fixture:
clerk_subject PK, nullable user_id UNIQUE/FK to users, non-null pool_scope and
nullable revoked_at. It intentionally has neither approved_at nor the modern
scope CHECK, exactly preserving the original publication case's setup. This is
not a replacement or modification of the current production schema definition.

No migrations are discovered or replayed and no migration ledger is created.
Publication-case DDL moved into the fixture; its behavioral assertions remain.
The production no-seeding snapshot additionally counts emergency_contacts,
matching the existing listEmergencyContacts call.

## Isolation

1. Python refuses all arguments before any work. Children receive an allowlisted
   environment with private HOME; no inherited credentials, PG/service/proxy or
   Node preload configuration.
2. Data, socket, bundle and marker files live under an owned 0700 temporary root;
   the socket is 0700 and the marker 0600. PostgreSQL has no TCP listeners and
   rejects host authentication.
3. Before importing pg, app.ts, the DB singleton, repositories or publication
   helpers, the test validates configuration keys, exact paths/owner/modes,
   current postmaster PID/data/socket/port and absence of TCP listeners.
4. A bootstrap pool connects with explicit private parameters and checks database
   identity, Unix-socket transport and empty listen_addresses. Only then does it
   create/verify fixtures and derive the child process's application URL.
5. A process-wide Socket.connect guard permits only that exact PostgreSQL socket
   and the actual test-owned 127.0.0.1 HTTP server/port. Other hosts, TCP database
   targets, Unix sockets and unregistered HTTP ports fail before connecting.
6. Real app and helper imports are dynamic and occur after validation. Bundling
   does not evaluate them. Bundles reject migrator/migration-directory/dotenv
   dependencies. The app and real repository must be present in the bundle.
7. Cleanup closes HTTP/pools and stops/removes the owned cluster, including test
   failure and interruption paths. Bundles are temporary, not project outputs.

These guards prevent accidental external/operational access through this runner;
they are not an OS sandbox against malicious code running as the same user.

## Twelve original results

All ten device test bodies are unchanged. All original publication assertions
are unchanged; only setup DDL moved and the no-seeding comparison gained contacts.

| Original behavioral case | Result |
|---|---|
| Issuer/environment isolation, legacy development grant, production no-fallback and revocation | PASS |
| Production reads never seed records/alerts without markers | PASS |
| Real POST changes only assigned targets and credential-bound Pi | PASS |
| Missing/invalid credentials and mismatched payload cannot mutate | PASS |
| Unassigned authenticated Pi returns 409 with no writes | PASS |
| Non-Pi credential identity is denied | PASS |
| Wrong association types fail before reading/device writes | PASS |
| Actual FK/UNIQUE/CHECK constraints reject invalid associations and protected deletion | PASS |
| Repository rejects trusted-identity/payload mismatch | PASS |
| Reading edits do not broadcast to unrelated device groups | PASS |
| Unassigned historical reading edit rolls back all state | PASS |
| Injected target-write failure rolls back reading, camera and Pi atomically | PASS |

Four separate tests cover environment-name rejection without reading values,
target validation, missing runner proof, and transport allow/deny boundaries.
They do not replace any original behavior test or mock the database.

## Regression verification

Final permitted verification: **556 passing automated tests plus 37 synthetic
inspection scenarios**, zero failures in the final runs:

| Suite / invocation | Passed |
|---|---:|
| `python3 -B artifacts/api-server/test/run-device-scoping.py` | 12 original + 4 isolation |
| `python3 -B artifacts/api-server/test/run-alarm-postgres-isolated.py` | 159 |
| `node artifacts/api-server/test/run-alarm-postgres-offline.mjs` | 28 |
| `node artifacts/api-server/test/run-alarm-persistence-offline.mjs` | 48 |
| `node artifacts/api-server/test/run-alarm-foundation.mjs` | 23 |
| API/auth/security/Zod and Settings lock/evidence/prerequisite tests below | 77 |
| Mobile `jest --config jest.native.config.cjs --runInBand` | 131, across 11 suites |
| `python3 -B -m unittest discover -s devices/raspberry-pi -p 'test_*.py' -v` | 74 |
| `python3 -B artifacts/api-server/reconciliation/validate-inspection-isolated.py` | 37 scenarios |

The 77-test invocation uses Node `--test --test-concurrency=1` on:

- API test directory: auth-client, clerk-proxy-bounds, device-auth,
  device-connections, device-ingestion-routing, publication-security,
  schema-migration, user-authorization (`.test.mjs`).
- Mobile tests/settings: release-check-lock, release-evidence,
  release-prerequisites (`.test.mjs`).

`sensor-incident-api.test.mjs` registers its cases through the private alarm
PostgreSQL runner; it is not a standalone test entry point. Its assertions are
included in the 159 count, not double-counted.

Running the existing routing-only regressions without an inherited connection
URL exposed an incomplete transitive DB stub. Their fixture now re-exports pure
schema definitions and throws on any DB access; a bundle assertion excludes the
real DB startup module. No routing assertions or application logic changed.

All regression commands used clean environments. Database suites created only
owned disposable clusters; HTTP tests used local test servers and native/Pi
tests used mocks. Initial command-resolution issues (the workspace pg dependency
and local Jest binary location) were corrected without installation or package
changes.

## Not executed / remaining boundary

The legacy live-service Playwright/release workflow and
`lib/db/test/records-persistence.mjs` were **not** run: they target a running
application/database, and the latter exposes a migration-execution phase.
Their existing setup was not made safe by this change. Running them under these
restrictions requires a separate faithful, test-owned fixture/API environment.
No broad release command, migration, push, deployment or operational query ran.

There is no blocker for these twelve tests now. Operational migration history
and storage activation still require separately approved investigation/planning.
Monitoring remains Disabled / Unknown; hardware, AI, notifications and storage
activation were not enabled.
