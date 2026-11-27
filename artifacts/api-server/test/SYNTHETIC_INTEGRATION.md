# Synthetic sensor-to-mobile integration

## Scope and verdict boundary

This is a test-only composition of implemented components, **not a newly
implemented production processing service**. It cannot establish that deployed
telemetry automatically creates incidents. Monitoring remains Disabled / Unknown.

Run from the workspace root:

```sh
python3 -B artifacts/api-server/test/run-synthetic-integration.py
```

The runner accepts no arguments or database/service targets. It uses an
allowlisted child environment, not inherited database credentials or tokens.
PostgreSQL uses the existing disposable Unix-socket runner and restricted writer
role. Source-defined prerequisites are fixtures, not executed migrations.

## Actual path exercised

1. `synthetic-sensor-flow.test.mjs` creates test-owned packets validated by the
   generated `CreateEsp32TelemetryBody` Zod contract. Distance/depth stay null.
2. Actual `observationFromTelemetry`, `receiptQuality`, policy eligibility and
   `evaluateRule` functions classify/evaluate synthetic inputs.
3. A **test-only** composition maps results to existing persistence contracts.
   Actual `withRuleTransaction` / `writeAtomically` persist state, incidents and
   transitions in disposable PostgreSQL. No production orchestrator is invented.
4. Actual authorization middleware, sensor-incident service/router and repository
   run over loopback HTTP. The session/grant provider and action-permission
   provider are explicitly synthetic. This does not validate external Clerk login.
5. Actual list, details, history and action response bodies are captured, unchanged,
   in a fresh private `contract.json`. The action receipt is Acknowledged while
   the later current incident is Resolved.
6. `mobile/tests/synthetic/sensor-flow.test.tsx` consumes that capture through the
   actual generated client, dedicated hooks and `SensorIncidentScreen`, with
   `customFetch` mocked. No live mobile HTTP fallback exists.

The capture has a synthetic producer marker, a private non-symlink parent, 0600
file mode and exclusive creation. It is removed on exit. Failed backend tests
stop the handoff; there is no checked-in/stale success-fixture fallback.
The new native suite lives outside the ordinary native test glob so it cannot
silently run without its fresh backend capture.

## New coverage

| Backend scenario | Checks |
|---|---|
| Threshold/lifecycle flow | Real reducer activation, repeated breach without duplicate incident, duplicate and out-of-order observations ignored, HTTP list/details/history, concurrent identical actions, recovery, old receipt replay after resolution, fresh repository hydration, legacy data unchanged |
| Sensor fault | Actual diagnostic classifier produces Fault/null, durable health incident, valid reading resolves |
| Stale receipt | Actual freshness classifier produces Stale/null, durable health incident, valid reading resolves |
| Missing receipt | Actual freshness classifier produces Missing/null, durable health incident, valid reading resolves |
| Unknown/invalid input | Null required temperature rejected before persistence; unmapped diagnostic becomes Unknown/null, not recovered/safe evidence |
| Uncertain delivery | Failure injected **after successful COMMIT**, same-key retry returns original receipt, changed fingerprint conflicts, revoked permission denies replay, unsigned reads denied |
| Competing actions/unavailable storage | Distinct concurrent actions commit exactly once; other request conflicts; unconfigured store returns explicit 503 |

Seven new PostgreSQL tests are registered by the existing private runner; the
registration module is not a standalone operational test entry point.

Six new native tests verify:

- Captured list/details/history decode and render, monitoring remains Unknown,
  timestamps display in Asia/Riyadh, and the screen distinguishes manual alerts.
- Uncertain delivery retries the identical key, reason and expected versions.
  An old Acknowledged receipt never replaces the captured current Resolved state.
- Offline snapshots explicitly block new actions.
- Each of 401, 403 and 503 remains an explicit failure, never an empty success.

Thresholds (42/40), diagnostic strings and millisecond freshness windows are
arbitrary **synthetic test inputs**, not approved SEDAD operational policies.
No actual readings, thresholds, calibration or approval permissions are inferred.
Legacy separation is checked against a source-defined `pool_alerts` fixture
before/after sensor lifecycle writes; no manual-alert route semantics are changed.

## Regression scope

After the new flow, the orchestrator runs the existing native suite, all 12
device/publication tests plus four isolation checks, the PostgreSQL/offline
persistence/foundation suites, the explicitly offline API/security/schema and
Settings-runner tests, Raspberry Pi unit tests and synthetic reconciliation
inspection scenarios.

It intentionally does **not** run live Settings/Playwright release workflows or
`lib/db/test/records-persistence.mjs`: those require running application/operational
database paths or migration execution. They are not safe substitutes for private
fixtures under this task's restrictions.

## Missing production components / integration blockers

- No production ingestion → observation ordering → evaluation → persistence
  orchestrator exists. The real POST telemetry route is not exercised as an
  alarm trigger here and is not wired to the evaluator.
- No production worker/watchdog emits stale/missing observations while telemetry
  is silent. Tests explicitly supply a synthetic clock to the pure classifier.
- Operational alarm storage remains unconfigured (503); no migration-history
  reconciliation, migration application or production role provisioning is done.
- Real policy thresholds, diagnostic mappings, calibration, rollout/activation
  and action permissions still require their existing explicit approvals.
- HTTP auth tests use controlled trusted-session providers, not external Clerk
  sessions. Mobile transport is mocked, not a deployed phone-to-service test.
- Notifications/delivery, AI, camera and motor/physical safety-net integration
  remain absent or disconnected and are not validated by these results.

Passing this suite proves the synthetic implemented-component path and contracts;
it does not establish physical safety, live delivery, or operational readiness.

## Verified results — 2026-11-28

The orchestrator completed successfully with **569 passing automated tests**:

| Suite | Passed |
|---|---:|
| Disposable PostgreSQL (159 existing + 7 new) | 166 |
| New captured-contract native tests | 6 |
| Existing native tests (11 suites) | 131 |
| Device/publication and isolation tests | 16 |
| PostgreSQL mapper offline tests | 28 |
| Persistence codec tests | 48 |
| Alarm foundation tests | 23 |
| Offline API/security/schema/Settings tests | 77 |
| Raspberry Pi offline tests | 74 |

Additionally, **37 synthetic reconciliation scenarios passed**. No final test
failures or skipped cases were reported by the invoked suites. The operational
workflows excluded above were not run and are not counted.
