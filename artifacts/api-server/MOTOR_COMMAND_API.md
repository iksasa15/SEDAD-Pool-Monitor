# Stage 5: simulation-only Safety Net HTTP API

## Status and safety boundary

Implemented and tested against the approved Stage 4 repository in a private,
socket-only disposable PostgreSQL cluster. **Not operationally activated.**

By default the application registers the router without a repository or
executor. An approved authenticated request therefore receives **503
`MOTOR_STORAGE_NOT_CONFIGURED`**, not an empty list, simulated movement, or
success. Runtime finalization now supplies an **explicit opt-in private runtime**
described below. It does not enable the workspace automatically, create a
database/schema, acquire a control session, or bypass Stage 4's guards.

Monitoring remains Disabled / Unknown. Existing manual alerts, incident-action
permissions, legacy Safety Net actions and mobile behavior are unchanged.

## Routes (under the existing `/api` prefix)

| Method | Path | Contract |
| --- | --- | --- |
| POST | `/pool/safety-net/commands` | `SafetyNetCommandInput`; 201 new / 200 identical replay |
| GET | `/pool/safety-net/commands?safetyNetDeviceId=...` | Bounded existing service list and control view |
| GET | `/pool/safety-net/commands/:commandId?safetyNetDeviceId=...` | Current command and control view |
| GET | `/pool/safety-net/commands/:commandId/history?safetyNetDeviceId=...` | Existing append-only event history and control view |
| GET | `/pool/safety-net/status?safetyNetDeviceId=...` | Existing control view |

The additional read-only history route exposes the existing Stage 2 history
operation without falsely promising that two separate service transactions form
one atomic details/history snapshot. Lists use the existing bounded simulation
store, not invented pagination.

POST fields are exactly `safetyNetDeviceId`, `action`, `idempotencyKey`,
`expectedSessionId`, `expectedBootId`, and `expectedGeneration`. Actions are
RAISE, LOWER and STOP. STOP requires null expected context; movement requires
the current context. The existing codec checks canonical uint64 generation
bounds. Unknown fields and query parameters, missing selectors, trailing
whitespace, malformed JSON and invalid IDs are rejected.

Responses always carry `simulationOnly: true` and
`physicalConfirmation: false`. Commands expose `simulatedOutcome`; physical
position remains UNKNOWN and physically stationary remains null. CONFIRMED
and VERIFIED simulator outcomes are **not** physical evidence. Tick values are
simulated monotonic milliseconds, **not Unix timestamps**. Actor snapshots,
Clerk identifiers and delivery frames are omitted from the public projection.

## Authentication, scope and authorization

1. Existing Clerk middleware verifies the request; app.ts uses getAuth's verified
   subject/issuer through verifiedGrantIdentity and existing findPrincipal.
2. Only then is a request-local MotorApiAccess issued. A WeakSet rejects client
   JSON and historical snapshots posing as verified context. The context holds
   frozen identity/principal copies; no actor, pool, role or Pi comes from input.
3. Existing pool-role policy applies: approved Owner/Admin may submit simulated
   commands; approved Member may read. This grants no hardware permission.
4. The facade requires an explicitly supplied, synthetic, test-owned
   environment/pool/device enrollment. pool_devices has no pool column:
   device type or a global device listing is **not** pool membership evidence.
5. Current grant and association checks run before service invocation, then
   again through Stage 2's Authorization port **inside** its device transaction
   lock, before idempotency lookup. Changing or revoking a grant during lock wait
   denies even a matching replay.
6. Association lookup must use the existing pi_device_associations relation and
   source-defined device types. Missing, ambiguous, revoked, differently scoped
   or mismatched links deny. Stage 4 separately locks and validates prerequisites
   during the transaction. No new ownership/association table is invented.

MotorApiOptions is a trusted server composition port, not a configuration HTTP
API. It accepts only a development-session provider and an explicit synthetic
storage namespace. Production composition is rejected. A future approved
composition must supply a current verified grant lookup and current association
lookup; no default snapshot-based authorization or operational DB client exists.

The facade delegates unchanged to SimulatedMotorCommandService. That service
and PostgresMotorRepository retain STOP priority, BLE ownership refusal,
outstanding-movement exclusion, immutable actor-bound request fingerprints,
original receipt replay and startup/incarnation fencing. There are no HTTP
session-acquisition, device-event, control-signal or execution endpoints.

## Explicit private runtime configuration

### Composition points

- `src/index.ts`: calls `createMotorSimulationRuntime` and installs the returned
  handle **before app.listen**. No handle is created without configuration.
- `src/services/motors/api/runtime.ts`: validates private configuration, creates
  a restricted writer pool, starts the existing PostgresMotorRepository and
  supplies it to the unchanged SafetyNetApiService / Stage 2 service.
- `src/services/motors/api/runtime-slot.ts`: defaults to the unavailable service;
  the registered router resolves the current service per request.
- `src/app.ts`: retains the existing Clerk middleware, origin protections and
  request limits. Configured motor routes and GET `/auth/me` use the shared
  `motorSessionAuthorization`, which reads actual SDK getAuth claims, verifies
  issuer/environment and loads the current private database grant.

Only these startup settings opt in (none was set by this work):

```text
SEDAD_MOTOR_SIMULATION_MODE=private-postgres
SEDAD_MOTOR_SIMULATION_CONFIG=/tmp/sedad-motor-repo-<owned-id>/runtime.json
NODE_ENV=development                         # or test
```

The path above is an illustrative placeholder, not an existing cluster.
Production, a nonempty deployment marker, live Clerk keys, unknown modes,
incomplete configuration and external targets are rejected before activation.
Both settings absent leave normal operation unchanged and motor storage
unconfigured. Invalid explicit configuration refuses startup, not a fallback.

The private root/socket directories must be owned by the current UID with no
group/other access, and canonical real paths (no symlinks). Configuration files
must be private regular files, at most 64 KiB. A sibling `target.json` must be
the approved disposable-runner manifest: exact marker/root/socket, port 5432,
database `sedad_motor_disposable` and per-cluster marker token. Its bootstrap
user is **never used** by the runtime: the role is fixed to `sedad_motor_writer`.
No connection URL is accepted.

`runtime.json` example (simulation-only numbers; **not physical timing approval**):

```json
{
  "version": 1,
  "environment": "synthetic-runtime",
  "associations": [{"safetyNetDeviceId": "net-a", "piDeviceId": "pi-a"}],
  "simulationLimits": {
    "sessionMs": 60000, "heartbeatMs": 30000, "grantMs": 10000, "maxRecords": 500
  },
  "commandTtlMs": 5000,
  "storageLimits": {
    "connectMs": 2000, "lockMs": 1000, "statementMs": 3000, "idleMs": 5000,
    "operationMs": 6000, "maxRows": 2000, "maxJournalSteps": 4000, "maxJsonBytes": 524288
  }
}
```

The approved disposable schema, roles, users, reviewed development grants and
Pi associations must already exist. Runtime startup executes **no DDL,
migration, seed, grant approval or association writes**. Test-owned source-shaped
grant prerequisites are in `test/fixtures/motor-runtime-grants.sql`; only the
private test harness executes that fixture. No real accounts or grants are copied.

The runtime driver never uses DATABASE_URL or inherited PG credentials/targets.
Host, database, restricted role, password callback, SSL and connection options
are explicit. Stage 4 additionally verifies database identity, disabled TCP,
Unix-socket access and the per-cluster marker before acquiring its global lease.
Authorization uses the extracted existing grant-query implementation; revoked
scoped grants cannot reactivate via legacy development fallback. Ambiguous
results deny rather than selecting the first row.

**Isolated mode blocks unrelated DB-backed API routes and telemetry with
503 `SIMULATION_ONLY_RUNTIME`.** It cannot redirect mobile polling or old
Safety Net actions to an operational database. Health, Clerk middleware/proxy,
GET `/auth/me` and the motor API remain available. After shutdown the mode stays
fail-closed and cannot fall back to operational grant lookup. Default mode
retains normal legacy routing.

There is no automatic simulation-session acquisition. Status/list can be read
immediately; movements require a separate fresh private simulation acquisition
through the existing server-side Stage 2 port. There is no HTTP acquisition,
device-event, UART or BLE endpoint. Restart preserves stored receipts and tick
ordering but fences execution; it never resumes a queued command. Virtual ticks
do not infer wall-clock freshness or physical state. Shutdown closes/fences the
executor and its private pool; ordinary signal handling is unchanged when off.

## Verification

Final runs:

| Check | Passed | Failed / skipped |
| --- | ---: | ---: |
| Stage 1 pure simulation | 169 | 0 |
| Stage 2 orchestration | 52 | 0 |
| Stage 4 repository plus Stage 5 HTTP/runtime | 140 = 95 + 29 + 16 | 0 |
| Disposable-runner cleanup | 8 | 0 |
| Zod contract, authorization and ingestion-routing regressions | 15 | 0 |
| **Total** | **384** | **0** |

Original Stage 5 OpenAPI generation and composite-library checks passed; no
contract changed during runtime finalization.
API-server typecheck and the runner's scoped strict TypeScript preflight passed.
The exact Zod export-set expectation was extended by the 12 generated
Stage 5 validators; historical corpus and all safety assertions remain intact.

Commands used:

```sh
pnpm --filter @workspace/api-spec run codegen
pnpm --filter @workspace/api-server run typecheck
node artifacts/api-server/test/run-motor-simulation-offline.mjs
node artifacts/api-server/test/run-motor-backend-simulation-offline.mjs
python3 -B artifacts/api-server/test/run-motor-postgres-isolated.py
env -i PATH="$PATH" HOME=/tmp NODE_ENV=test node --test \
  artifacts/api-server/test/schema-migration.test.mjs \
  artifacts/api-server/test/user-authorization.test.mjs \
  artifacts/api-server/test/device-ingestion-routing.test.mjs
git diff --check
```

Saved runtime-finalization logs:
`/tmp/sedad-stage5-runtime-stage1.log`, `/tmp/sedad-stage5-runtime-stage2.log`,
`/tmp/sedad-stage5-runtime-postgres.log`, `/tmp/sedad-stage5-runtime-contract-auth.log`.
These logs are temporary evidence, not durable production/hardware evidence.

Durable copies of this final run were also saved under
`generated-artifacts/sedad-stage5-runtime-evidence-nbYIEL/`:
`stage1.log`, `stage2.log`, `postgres.log`, `contract-auth.log`, and `SHA256SUMS`.
This unique output directory is ignored by Git/deployment and does not overwrite
earlier evidence. It is separate from the 15 source/package/documentation changes
listed below.

### New HTTP tests

Coverage includes authorized creation, details, list, status and history;
unconfigured storage; unauthenticated/unapproved/cross-pool/unbound identities;
unrecognized roles, Member/Owner/Admin policy; cross-net command/history
isolation; missing, ambiguous, mismatched and revoked association views;
source-defined wrong device type; malformed/hostile fields and uint64 overflow;
identical retries/conflicting fingerprints; actual HTTP socket loss after
commit; stale context; replay after later command changes; revoked grants before
replay, including revocation between preflight and locked lookup; concurrent
identical and opposing commands; deterministic queued STOP priority; BLE refusal;
association revocation during lock wait; forged provenance, refused production
composition and sanitized failures.

The original 29 HTTP tests use real Express routing, existing authorization middleware, actual
Stage 2 logic and Stage 4 PostgreSQL with the restricted writer role. Verified
Clerk-session and current-grant providers are synthetic: no Clerk network or
real-account authentication is claimed.

The additional 16 runtime tests use **actual Clerk middleware and getAuth** with
locally RSA-signed JWTs and an offline test public key, not replacement subject
or principal providers. They exercise real SQL scoped grants, Member roles,
revocation during lock wait before replay, Pi associations, opt-in/default
availability, bad signatures/expiry/issuer/authorized party, production refusal,
private-file/target guards, invalid limits, poisoned PG environment, restart
fencing, shutdown and exclusion of legacy/device execution paths. No live Clerk
account, managed-tenant network call or hardware behavior is claimed.

The initial isolated run had two test-setup failures: Stage 4 correctly forbade
deleting/updating its immutable prerequisite rows. Tests were corrected without
changing the fixture or disabling its protections. Association revocation is
explicitly modeled at the trusted provider boundary; it is **not** a test of an
operational association-deletion workflow. The wrong-type case inserts new
transaction-owned records, runs real type-filtering SQL and rolls back.

## Remaining blockers / explicitly deferred work

- No operational motor storage, schema migration, privileges or activation has
  been approved or installed. Stage 4 remains disposable/single-executor only.
- No operational pool-to-Safety-Net enrollment can be inferred from the current
  global device table. Private simulation enrollment must be supplied explicitly;
  any future operational registry must be separately approved.
- No real Pi polling, UART/BLE writes, firmware, motor output or physical feedback
  is implemented here. No real session can be acquired through these endpoints.
- No mobile integration (Stage 6), live session exercise or hardware testing
  was performed. Existing generated client additions are contracts only.
- The failed existing API workflow was not started/restarted, to avoid
  operational startup/DB effects. HTTP verification used only the private
  test-owned server; no live application availability is claimed.
- Hardware permissions, monitoring, AI, camera and notifications remain disabled.

## Exact runtime-finalization file inventory

```text
artifacts/api-server/MOTOR_COMMAND_API.md
artifacts/api-server/package.json
artifacts/api-server/src/app.ts
artifacts/api-server/src/index.ts
artifacts/api-server/src/middleware/motor-session-authorization.ts
artifacts/api-server/src/routes/safety-net-commands.ts
artifacts/api-server/src/services/motors/api/runtime-slot.ts
artifacts/api-server/src/services/motors/api/runtime.ts
artifacts/api-server/src/services/principal-lookup.ts
artifacts/api-server/src/services/user-access.ts
artifacts/api-server/test/fixtures/motor-runtime-grants.sql
artifacts/api-server/test/motor-postgres-integration.test.mjs
artifacts/api-server/test/motor-runtime-api.test.mjs
artifacts/api-server/test/prepare-motor-postgres-tests.mjs
pnpm-lock.yaml
```

Added direct pg/types dependencies reuse the already installed workspace
versions; offline installation ran with lifecycle scripts disabled.

## Historical inventory: original Stage 5 increment

Application / handwritten tests / documentation:

```text
artifacts/api-server/MOTOR_COMMAND_API.md
artifacts/api-server/src/app.ts
artifacts/api-server/src/middleware/user-authorization.ts
artifacts/api-server/src/routes/index.ts
artifacts/api-server/src/routes/safety-net-commands.ts
artifacts/api-server/src/services/motors/api/access.ts
artifacts/api-server/src/services/motors/api/service.ts
artifacts/api-server/test/motor-postgres-integration.test.mjs
artifacts/api-server/test/prepare-motor-postgres-tests.mjs
artifacts/api-server/test/safety-net-command-api.test.mjs
artifacts/api-server/test/schema-migration.test.mjs
lib/api-spec/openapi.yaml
lib/api-zod/src/index.ts
```

Generated files (regenerated, not hand-edited):

```text
lib/api-client-react/src/generated/api.schemas.ts
lib/api-client-react/src/generated/api.ts
lib/api-zod/src/generated/api.ts
lib/api-zod/src/generated/types/index.ts
lib/api-zod/src/generated/types/getSafetyNetCommandHistoryParams.ts
lib/api-zod/src/generated/types/getSafetyNetCommandParams.ts
lib/api-zod/src/generated/types/getSafetyNetControlStatusParams.ts
lib/api-zod/src/generated/types/listSafetyNetCommandsParams.ts
lib/api-zod/src/generated/types/motorBadRequestResponse.ts
lib/api-zod/src/generated/types/motorConflictResponse.ts
lib/api-zod/src/generated/types/motorForbiddenResponse.ts
lib/api-zod/src/generated/types/motorNotFoundResponse.ts
lib/api-zod/src/generated/types/motorSafetyNetIdParameter.ts
lib/api-zod/src/generated/types/motorUnauthenticatedResponse.ts
lib/api-zod/src/generated/types/motorUnavailableResponse.ts
lib/api-zod/src/generated/types/safetyNetApiError.ts
lib/api-zod/src/generated/types/safetyNetCommand.ts
lib/api-zod/src/generated/types/safetyNetCommandAction.ts
lib/api-zod/src/generated/types/safetyNetCommandDetails.ts
lib/api-zod/src/generated/types/safetyNetCommandEvent.ts
lib/api-zod/src/generated/types/safetyNetCommandEventFrom.ts
lib/api-zod/src/generated/types/safetyNetCommandEventKind.ts
lib/api-zod/src/generated/types/safetyNetCommandEventTo.ts
lib/api-zod/src/generated/types/safetyNetCommandHistory.ts
lib/api-zod/src/generated/types/safetyNetCommandInput.ts
lib/api-zod/src/generated/types/safetyNetCommandInputAction.ts
lib/api-zod/src/generated/types/safetyNetCommandList.ts
lib/api-zod/src/generated/types/safetyNetCommandReceipt.ts
lib/api-zod/src/generated/types/safetyNetCommandSimulatedOutcome.ts
lib/api-zod/src/generated/types/safetyNetCommandStatus.ts
lib/api-zod/src/generated/types/safetyNetControl.ts
lib/api-zod/src/generated/types/safetyNetControlOwner.ts
lib/api-zod/src/generated/types/safetyNetControlPhysicalPosition.ts
lib/api-zod/src/generated/types/safetyNetControlSimulatedUartOutputs.ts
lib/api-zod/src/generated/types/safetyNetControlStatus.ts
```

No Stage 1/2/4 core source, operational schema/migration/journal, database
configuration, mobile, device/hardware or existing PostgreSQL fixture was changed.
