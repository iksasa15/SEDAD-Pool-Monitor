# Sensor alarm foundation — DISABLED

## Release boundary

The team chose **Build disabled foundation first**. This release adds pure,
offline-testable rule logic and an authorized readiness endpoint. It does not
implement or activate unattended monitoring.

- No safety threshold, diagnostic mapping, cadence, calibration or policy is seeded.
- No database migration is generated, registered or applied.
- No new Drizzle tables are exported, so automatic schema discovery cannot silently
  include the proposed alarm tables during a publish.
- The ESP32 ingestion transaction, token verification, legacy alerts, existing
  records and Pi/Camera/Net associations are unchanged.
- No worker runs; no job or sensor incident is written.
- No AI, motor, push, SMS or email integration is called.
- There is no environment flag or API to bypass the foundation activation barrier.

`GET /api/pool/monitoring-status` uses existing Clerk and authorized-pool checks.
It always returns Unknown, disabled, evaluatedAt null. Missing tables are not
queried. A received telemetry value is not a safety assessment.

Home preserves its existing components/styles, but displays Unknown and an em dash
instead of legacy Safe/risk12. Demo/old-server/API-error responses cannot establish
safety. The manual Test Emergency Alert remains separate and available under its
existing authorization. Legacy `/pool/status` is unchanged for compatibility and
must not be used as authoritative sensor safety.

## Pure components

- `src/services/alarms/types.ts`: typed observations, policies, durable-state shape,
  incident snapshots, transitions, stable scope/device/rule identity.
- `policy-validation.ts`: explicit approval, diagnostic mappings, units,
  hysteresis, timing/counts and calibration approval/expiry requirements.
- `quality.ts`: maps raw telemetry to metric quality without AI/net decisions,
  inventing values or deriving salinity; separate receipt freshness classifier.
- `evaluator.ts`: deterministic reducer; inclusive thresholds, both duration and
  sample-count persistence, hysteresis, faults/stale/missing, duplicate/order
  protection, policy-version guard and fresh-evidence recovery.
- `lifecycle.ts`: acknowledgment and false-alarm pure transitions, actor/reason/
  timestamp validation, version conflict detection. Authorization is the caller's
  responsibility. No live action route exists yet.
- `foundation.ts`: intentionally permanent disabled status for this release.

All timestamps in the pure model are UTC epoch milliseconds. Production storage
will use timestamptz. All values in tests are **synthetic algorithm fixtures**;
none are recommended safety values, real credentials or active policies.

## Semantics and limits

1. Active/Acknowledged are open states. Acknowledging does not mark water healthy.
2. Unknown, Fault, Stale and Missing cannot resolve a threshold incident.
3. Gaps/quality changes break consecutive breach/recovery persistence.
4. An open incident retains its original policy revision. A changed policy never
   silently closes it; approved reconciliation is required.
5. False alarm records a disposition, not evidence of recovery. A continuing
   breach can immediately open a new incident; no suppression is invented. The
   team must approve re-notification/suppression semantics before live use.
6. Record IDs/sequences alone do not prove distinct physical samples. Production
   must distinguish receipt time from trusted device measurement identity.
7. JSON serialization tests demonstrate state reconstruction only. They do NOT
   prove PostgreSQL persistence, concurrency, unique indexes, transactions,
   crash recovery, push delivery or hardware performance.
8. A calibration declares raw input units and an approved affine mapping to metres.
   The API currently does not independently attest units. Installation/unit
   verification and more complex calibration needs remain approval blockers.
9. Calibration uncertainty is treated conservatively, never as proof of recovery.
10. The caller must verify diagnostic quality before freshness evaluation; receiving
    malformed or faulty packets must not refresh last-valid observation time.

## Approval checklist — no default answers

- Temperature: units; trip/recovery limits; high/low rules and severity.
- TDS: units, probe calibration/temperature compensation and approved limits.
- Water level: physical datum, direction, raw field/units, installation identity,
  reviewed mapping, valid range, uncertainty, approval and expiry.
- Diagnostic strings: explicit healthy/fault mappings, unknown behavior.
- Sampling: cadence, max gaps, duration/count persistence and recovery.
- Stale/missing: per-metric age, startup grace and monitoring enrollment.
- Actors: roles allowed to acknowledge/dispute/approve, false-alarm semantics.
- Availability/delivery: continuously running evaluator, outage handling,
  foreground versus closed-app notification requirements.

## Remaining implementation (requires separate approval)

1. Review migration history; prepare additive migration using the proposal below.
   No operational database command is authorized by this document.
2. Implement durable repository; reading + job in the same ingestion transaction.
   Existing HTTP201 means reading/job persisted, not evaluated or notified.
3. Process jobs in ingestion order, lock stable scope/device/rule keys, enforce one
   open incident in PostgreSQL, and commit state/transitions/job together.
4. Add leasing/retry/startup reconciliation and watchdog using database time.
   Expose queue lag/errors as Unknown. No timer operates while backend is stopped.
5. Add bounded verified-device sensor-health reports for unavailable required
   numeric readings without breaking the current telemetry payload contract.
6. Add scoped incident/action/policy/calibration APIs, concurrency and idempotency.
7. Integrate authoritative incidents into History/Emergency/foreground effects
   without relabeling legacy test events or changing mock net behavior.
8. Run isolated database and full incident-flow tests before enabling any rule.
   All live migrations, activation and publishing require separate authorization.

## Draft storage design — DOCUMENTATION ONLY, NOT A MIGRATION

Seven tables, no changes to existing tables or rows:

| Proposed table | Key data and constraints |
| --- | --- |
| alarm_policies | id, pool_scope, device_id FK, rule_key, revision, immutable config JSONB, Draft/Approved metadata; unique scope/device/rule/revision |
| sensor_calibrations | id, device_id FK, installation_id, approved mapping/config JSONB, approver, approved_at, expires_at |
| alarm_monitoring_devices | scope + device FK composite key, explicit enrollment, approved cadence/grace and last valid per-metric receipt state |
| alarm_rule_states | scope/device/rule primary key, policy version, last ordered ingestion sequence, breach/recovery counters and timestamptz, last quality, open incident link |
| sensor_incidents | id, scope/device FK/rule, policy/calibration evidence, lifecycle status, first observation, activation/ack/closed timestamps, verified actors and version |
| sensor_incident_transitions | id, incident FK, unique transition sequence, from/to state, UTC time, actor, reason and bounded observation evidence |
| alarm_evaluation_jobs | id, telemetry FK, unique telemetry id, monotonic ingestion order, Pending/Leased/Done/Failed state, attempt count, lease expiry, bounded sanitized error |

Required PostgreSQL constraint proposal (do not execute):

```sql
CREATE UNIQUE INDEX sensor_incidents_one_open_rule
ON sensor_incidents (pool_scope, device_id, rule_key)
WHERE status IN ('Active', 'Acknowledged');
```

Additional requirements: FK validation, allowed-state checks, nonnegative
counters, unique job identity and atomic append-only transition writes.
No ON DELETE CASCADE from existing device records; retention/deletion requires
review. Migration numbering and Drizzle metadata must be determined from the
actual applied history, not guessed. No SQL file is added to the migration runner.

## Offline validation commands

```sh
pnpm --filter @workspace/api-server run test:alarms:offline
pnpm --filter @workspace/api-server run typecheck
pnpm --filter @workspace/mobile run test:settings:native --runTestsByPath tests/native/monitoring-status.test.tsx tests/native/esp32-dashboard.test.tsx
pnpm --filter @workspace/mobile run typecheck
```

The alarm runner bundles only pure logic, authorization and the disabled route.
It rejects a bundle importing the DB/provider packages and runs with no inherited
database, Clerk or device environment variables. It creates temporary test output
only and removes it on completion. No test calls the running API or hardware.
