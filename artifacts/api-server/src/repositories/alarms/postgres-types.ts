/**
 * Provisional SQL row contracts only. No driver, client, pool or environment.
 * Read values remain unknown until the Phase 1 codecs validate them.
 * Write BIGINT values are canonical decimal strings, not driver-coerced numbers.
 */
export const CONTEXT_COLUMNS = [
  "schema_version", "environment", "pool_scope", "device_id", "rule_key",
] as const;
export const POLICY_COLUMNS = [
  ...CONTEXT_COLUMNS, "policy_id", "revision", "row_version", "created_at_ms",
  "created_actor", "approval_state", "configuration", "calibration_snapshot",
  "approval_actor", "approved_at_ms", "approval_reference", "approval_content_digest",
] as const;
export const INCIDENT_COLUMNS = [
  ...CONTEXT_COLUMNS, "incident_id", "status", "activated_at_ms",
  "acknowledged_at_ms", "acknowledged_by", "acknowledged_actor", "closed_at_ms",
  "policy_id", "policy_revision", "incident_version", "last_event_at_ms",
  "created_at_ms", "updated_at_ms",
] as const;
export const STATE_COLUMNS = [
  ...CONTEXT_COLUMNS, "row_version", "updated_at_ms", "policy_id", "policy_revision",
  "retired_policy_ids", "last_sequence", "last_observed_at_ms", "breach_since_ms",
  "breach_samples", "recovery_since_ms", "recovery_samples", "condition",
  "latest_incident_id",
] as const;
export const TRANSITION_COLUMNS = [
  ...CONTEXT_COLUMNS, "transition_id", "incident_id", "resulting_version",
  "from_status", "to_status", "event_at_ms", "actor_id", "actor_snapshot",
  "reason", "observation_id", "recorded_at_ms", "idempotency_key", "request_fingerprint",
] as const;

type Columns<T extends readonly string[]> = Readonly<Record<T[number], unknown>>;
/** Exact SELECT projections: omitted or unexpected columns are errors. */
export type PostgresPolicyRow = Columns<typeof POLICY_COLUMNS>;
export type PostgresIncidentRow = Columns<typeof INCIDENT_COLUMNS>;
export type PostgresRuleStateRow = Columns<typeof STATE_COLUMNS>;
export type PostgresTransitionRow = Columns<typeof TRANSITION_COLUMNS>;

/**
 * Intentionally no connection/transaction interfaces in this increment.
 * No action identity is constructed here; JSONB actors are historical snapshots.
 */
export type PostgresBigintParameter = string;
