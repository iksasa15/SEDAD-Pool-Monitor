# Stage 5: simulation-only Safety Net HTTP API

## Status and safety boundary

Implemented and tested against the approved Stage 4 repository in a private,
socket-only disposable PostgreSQL cluster. **Not operationally activated.**

The application registers the router without a repository or executor. An
approved authenticated request therefore receives **503
`MOTOR_STORAGE_NOT_CONFIGURED`**, not an empty list, simulated movement, or
success. This increment does not read operational connection settings, create a
pool, start a simulation session in the application, or bypass Stage 4's
disposable-target guards. There is no feature flag or environment-variable
activation path.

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

## Verification

Final runs:

| Check | Passed | Failed / skipped |
| --- | ---: | ---: |
| Stage 1 pure simulation | 169 | 0 |
| Stage 2 orchestration | 52 | 0 |
| Stage 4 repository plus Stage 5 HTTP | 124 = 95 existing + 29 new | 0 |
| Disposable-runner cleanup | 8 | 0 |
| Zod contract migration and existing authorization regressions | 13 | 0 |
| **Total** | **366** | **0** |

OpenAPI code generation plus composite-library TypeScript checks passed.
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
  artifacts/api-server/test/user-authorization.test.mjs
git diff --check
```

Saved final-run logs:
`/tmp/sedad-stage5-stage1.log`, `/tmp/sedad-stage5-stage2.log`,
`/tmp/sedad-stage5-postgres.log`, `/tmp/sedad-stage5-contract-auth.log`.
These logs are temporary evidence, not durable production/hardware evidence.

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

HTTP tests use real Express routing, existing authorization middleware, actual
Stage 2 logic and Stage 4 PostgreSQL with the restricted writer role. Verified
Clerk-session and current-grant providers are synthetic: no Clerk network or
real-account authentication is claimed.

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
  global device table. Any future registry must be explicitly approved.
- No real Pi polling, UART/BLE writes, firmware, motor output or physical feedback
  is implemented here. No real session can be acquired through these endpoints.
- No mobile integration (Stage 6), live session exercise or hardware testing
  was performed. Existing generated client additions are contracts only.
- The failed existing API workflow was not started/restarted, to avoid
  operational startup/DB effects. HTTP verification used only the private
  test-owned server; no live application availability is claimed.
- Hardware permissions, monitoring, AI, camera and notifications remain disabled.

## Exact source-file inventory for this increment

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
