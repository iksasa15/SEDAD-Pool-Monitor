# Sensor-incident service/API: prepared, storage unwired, monitoring disabled

## Routes (under `/api`)

Base: `/pool/devices/:deviceId/sensor-rules/:ruleKey/incidents`

- `GET base`: keyset-paginated sensor incidents (`limit` 1–100, default 25; optional cursor).
- `GET base/:incidentId`: details and the current rule `stateVersion`; the latter
  is null for an older incident that is no longer latest.
- `GET base/:incidentId/history`: paginated append-only transitions.
- `POST base/:incidentId/actions`: acknowledge or report false alarm, with
  `reason`, `idempotencyKey`, `expectedStateVersion`, `expectedIncidentVersion`.

Contracts live in the OpenAPI specification; generated helpers are not connected
to the mobile application. These are NOT `/alerts`, manual test alerts, AI
detections, drowning-risk scores or confirmed motor states. Times are integer UTC
epoch milliseconds. Public DTOs omit Clerk subject/issuer, internal actor IDs,
stored authorization snapshots and request fingerprints.

## Trust and authorization

The existing app path first uses Clerk `getAuth` after Clerk middleware, validates
issuer/environment with `verifiedGrantIdentity`, and obtains the internal principal
with `findPrincipal`. Only then does it bind a frozen sensor-incident access object
to this request. The access module tracks issued objects with a private WeakSet:
JSON shaped like an actor/access record is not trusted.

Environment and pool scope come exclusively from that verified identity and
current internal grant. Device/rule/incident path values are selectors, not
authorization. Reads require an already persisted full environment/pool/device/rule
state. Repository codecs bind every row/cursor to that same scope. The existing
device FK proves device existence. `pool_devices` has no pool column; global device
list membership is therefore NOT treated as pool authorization. There is no
automatic rule enrollment, guessed pool, invented pool table or cross-pool fallback.
This authorizes the scoped alarm records; it does not independently certify a
device's physical installation.

Approved existing pool users can reach the new read routes. **No existing role or
manual-alert permission grants new sensor-action rights.** The global authorization
middleware has an optional explicit sensor-action permission hook, default denied.
The service independently requires an explicit action permission callback and the
repository requires its request-bound authorizer on each invocation/replay.
Production config supplies neither new action permission.

An authorizer checks current access and action permission, not the current incident
status or expected versions. Those belong AFTER receipt lookup. This preserves
authorized historical replay after later lifecycle changes. Identity changes
during a service operation fail closed.

## Idempotency and storage

Actions delegate directly to `executeIncidentAction`; there is no preliminary
state/version read. Its full scoped lock, canonical fingerprint, immutable receipt,
version checks and atomic writes remain authoritative. Public action responses are
a stable projection of the ORIGINAL transition receipt, not current incident data.
Same-key/different-request conflicts, stale versions and lifecycle conflicts are
409. Commit uncertainty is 503 with `COMMIT_OUTCOME_UNKNOWN`: do not automatically
retry with another key. An exact retry must reauthorize.

The default router deliberately uses an UNCONFIGURED repository factory. Authorized
reads return 503 `ALARM_STORAGE_NOT_CONFIGURED`; actions are denied before a store is
obtained. It never imports/constructs an operational pool, applies schema, creates
data or silently returns demo/empty results for unavailable storage.

## Error contract

- 400: invalid selectors, pagination, body or forbidden client identity/scope fields.
- 401: missing verified session/provenance.
- 403: no approved pool access, absent/denied sensor-action permission.
- 404: no rule/incident/cursor in the authorized scope.
- 409: lifecycle/version/idempotency conflicts.
- 503: storage unconfigured/unavailable/corrupt, authorization failure or uncertain commit.

SQL, arbitrary exception text, secret values and malformed row contents never enter
these errors. The existing manual alert routes and update semantics are unchanged.

## Remaining explicit integration decisions

1. Approve the sensor-action permission policy and its trusted server source.
   Owner/Admin status alone is not approval.
2. Reconcile migration history and separately approve schema deployment/storage
   wiring. No migration number or applied database history is assumed here.
3. Inject a request-bound repository/permission composition only after those gates.
4. Physical device enrollment/calibration and any general multi-pool device ownership
   model remain separate work; this phase does not invent them.

Monitoring still returns Disabled / Unknown. There is no evaluator ingestion hook,
worker, approval activation, notification, AI, motor or hardware integration.

## Isolated verification

The existing private PostgreSQL runner now registers synthetic Express API tests
against its owned socket-only cluster. HTTP requests target only an ephemeral
loopback server created and closed by each test; no running application, real Clerk
service, operational database or external endpoint is contacted.

```
python3 artifacts/api-server/test/run-alarm-postgres-isolated.py
node artifacts/api-server/test/run-alarm-postgres-offline.mjs
node artifacts/api-server/test/run-alarm-persistence-offline.mjs
node artifacts/api-server/test/run-alarm-foundation.mjs
```
