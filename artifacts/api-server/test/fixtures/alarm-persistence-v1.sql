-- PROVISIONAL DISPOSABLE TEST FIXTURE. NOT AN APPROVED OPERATIONAL MIGRATION.
-- Executed only by the private PostgreSQL test harness, never operational tools.
-- Requires the validation helpers and source-derived pool_devices prerequisite.
-- Exactly four alarm tables. No monitoring, approval or operational storage.
-- Stored actors are snapshots, NOT verified authority. Cross-row history,
-- ordering, authorization and approval digest binding remain adapter boundaries.
-- Policy IDs, including Drafts, are retained: DELETE and TRUNCATE are denied.

CREATE TABLE public.alarm_policies (
  schema_version SMALLINT NOT NULL CHECK (schema_version = 1),
  environment TEXT COLLATE "C" NOT NULL CHECK (environment IN ('development','production')),
  pool_scope TEXT COLLATE "C" NOT NULL CHECK (pool_scope = 'sedad-existing-pool'),
  device_id TEXT COLLATE "C" NOT NULL REFERENCES public.pool_devices(id) ON UPDATE NO ACTION ON DELETE NO ACTION,
  rule_key TEXT COLLATE "C" NOT NULL,
  policy_id TEXT COLLATE "C" NOT NULL,
  revision BIGINT NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  row_version BIGINT NOT NULL CHECK (row_version BETWEEN 1 AND 9007199254740991),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms BETWEEN -62135596800000 AND 253402300799999),
  created_actor JSONB NOT NULL CHECK (jsonb_typeof(created_actor) = 'object'),
  approval_state TEXT COLLATE "C" NOT NULL CHECK (approval_state IN ('Draft','Approved')),
  configuration JSONB NOT NULL CHECK (jsonb_typeof(configuration) = 'object'),
  calibration_snapshot JSONB CHECK (calibration_snapshot IS NULL OR jsonb_typeof(calibration_snapshot) = 'object'),
  approval_actor JSONB,
  approved_at_ms BIGINT CHECK (approved_at_ms BETWEEN -62135596800000 AND 253402300799999),
  approval_reference TEXT,
  approval_content_digest TEXT COLLATE "C",
  PRIMARY KEY (environment,pool_scope,device_id,rule_key,policy_id,revision),
  CHECK (public.sedad_alarm_v1_text(device_id) AND public.sedad_alarm_v1_text(rule_key)
    AND public.sedad_alarm_v1_text(policy_id)),
  CHECK (public.sedad_alarm_v1_actor(created_actor,environment)),
  CHECK (public.sedad_alarm_v1_configuration(configuration,device_id,approval_state = 'Approved')),
  CHECK (approval_actor IS NULL OR public.sedad_alarm_v1_actor(approval_actor,environment,true)),
  CHECK (approval_reference IS NULL OR public.sedad_alarm_v1_text(approval_reference)),
  CHECK (approval_state = 'Draft' OR public.sedad_alarm_v1_calibration(calibration_snapshot,configuration,device_id,environment,
    approval_actor,approved_at_ms,approval_reference)),
  CHECK (COALESCE(
    (approval_state = 'Draft' AND calibration_snapshot IS NULL AND approval_actor IS NULL
      AND approved_at_ms IS NULL AND approval_reference IS NULL AND approval_content_digest IS NULL)
    OR (approval_state = 'Approved' AND approval_actor IS NOT NULL
      AND jsonb_typeof(approval_actor) = 'object' AND approved_at_ms IS NOT NULL
      AND approved_at_ms >= created_at_ms AND approval_reference IS NOT NULL
      AND approval_content_digest IS NOT NULL
      AND octet_length(approval_content_digest) = 64
      AND approval_content_digest ~ '^[0-9a-f]{64}$'), FALSE))
);
CREATE INDEX alarm_policies_device_idx ON public.alarm_policies (device_id);

CREATE TABLE public.sensor_incidents (
  schema_version SMALLINT NOT NULL CHECK (schema_version = 1),
  environment TEXT COLLATE "C" NOT NULL CHECK (environment IN ('development','production')),
  pool_scope TEXT COLLATE "C" NOT NULL CHECK (pool_scope = 'sedad-existing-pool'),
  device_id TEXT COLLATE "C" NOT NULL,
  rule_key TEXT COLLATE "C" NOT NULL,
  incident_id TEXT COLLATE "C" NOT NULL,
  status TEXT COLLATE "C" NOT NULL CHECK (status IN ('Active','Acknowledged','Resolved','False alarm')),
  activated_at_ms BIGINT NOT NULL CHECK (activated_at_ms BETWEEN -62135596800000 AND 253402300799999),
  acknowledged_at_ms BIGINT CHECK (acknowledged_at_ms BETWEEN -62135596800000 AND 253402300799999),
  acknowledged_by TEXT COLLATE "C",
  acknowledged_actor JSONB CHECK (acknowledged_actor IS NULL OR jsonb_typeof(acknowledged_actor) = 'object'),
  closed_at_ms BIGINT CHECK (closed_at_ms BETWEEN -62135596800000 AND 253402300799999),
  policy_id TEXT COLLATE "C" NOT NULL,
  policy_revision BIGINT NOT NULL CHECK (policy_revision BETWEEN 1 AND 9007199254740991),
  incident_version BIGINT NOT NULL CHECK (incident_version BETWEEN 1 AND 3),
  last_event_at_ms BIGINT NOT NULL CHECK (last_event_at_ms BETWEEN -62135596800000 AND 253402300799999),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms BETWEEN -62135596800000 AND 253402300799999),
  updated_at_ms BIGINT NOT NULL CHECK (updated_at_ms BETWEEN -62135596800000 AND 253402300799999),
  PRIMARY KEY (environment,pool_scope,device_id,rule_key,incident_id),
  CHECK (public.sedad_alarm_v1_text(device_id) AND public.sedad_alarm_v1_text(rule_key)
    AND public.sedad_alarm_v1_text(incident_id) AND public.sedad_alarm_v1_text(policy_id)),
  CHECK (acknowledged_by IS NULL OR public.sedad_alarm_v1_text(acknowledged_by)),
  CHECK (acknowledged_actor IS NULL OR (public.sedad_alarm_v1_actor(acknowledged_actor,environment)
    AND acknowledged_actor->>'internalUserId' = acknowledged_by)),
  FOREIGN KEY (environment,pool_scope,device_id,rule_key,policy_id,policy_revision)
    REFERENCES public.alarm_policies(environment,pool_scope,device_id,rule_key,policy_id,revision)
    ON UPDATE NO ACTION ON DELETE NO ACTION,
  CHECK ((acknowledged_at_ms IS NULL AND acknowledged_by IS NULL AND acknowledged_actor IS NULL)
    OR (acknowledged_at_ms IS NOT NULL AND acknowledged_by IS NOT NULL AND acknowledged_actor IS NOT NULL)),
  CHECK ((status = 'Active' AND incident_version = 1 AND acknowledged_at_ms IS NULL AND closed_at_ms IS NULL)
    OR (status = 'Acknowledged' AND incident_version = 2 AND acknowledged_at_ms IS NOT NULL AND closed_at_ms IS NULL)
    OR (status IN ('Resolved','False alarm') AND closed_at_ms IS NOT NULL
      AND incident_version = CASE WHEN acknowledged_at_ms IS NULL THEN 2 ELSE 3 END)),
  CHECK (acknowledged_at_ms IS NULL OR acknowledged_at_ms >= activated_at_ms),
  CHECK (closed_at_ms IS NULL OR closed_at_ms >= COALESCE(acknowledged_at_ms,activated_at_ms)),
  CHECK (last_event_at_ms >= activated_at_ms
    AND (acknowledged_at_ms IS NULL OR last_event_at_ms >= acknowledged_at_ms)
    AND (closed_at_ms IS NULL OR last_event_at_ms >= closed_at_ms)),
  CHECK (created_at_ms >= activated_at_ms AND updated_at_ms >= created_at_ms AND updated_at_ms >= last_event_at_ms)
);
CREATE UNIQUE INDEX sensor_incidents_one_open_idx
  ON public.sensor_incidents(environment,pool_scope,device_id,rule_key)
  WHERE status IN ('Active','Acknowledged');
CREATE INDEX sensor_incidents_history_idx
  ON public.sensor_incidents(environment,pool_scope,device_id,rule_key,activated_at_ms DESC,incident_id DESC);
CREATE INDEX sensor_incidents_policy_idx
  ON public.sensor_incidents(environment,pool_scope,device_id,rule_key,policy_id,policy_revision);

CREATE TABLE public.alarm_rule_states (
  schema_version SMALLINT NOT NULL CHECK (schema_version = 1),
  environment TEXT COLLATE "C" NOT NULL CHECK (environment IN ('development','production')),
  pool_scope TEXT COLLATE "C" NOT NULL CHECK (pool_scope = 'sedad-existing-pool'),
  device_id TEXT COLLATE "C" NOT NULL,
  rule_key TEXT COLLATE "C" NOT NULL,
  row_version BIGINT NOT NULL CHECK (row_version BETWEEN 0 AND 9007199254740991),
  updated_at_ms BIGINT NOT NULL CHECK (updated_at_ms BETWEEN -62135596800000 AND 253402300799999),
  policy_id TEXT COLLATE "C" NOT NULL,
  policy_revision BIGINT NOT NULL CHECK (policy_revision BETWEEN 1 AND 9007199254740991),
  retired_policy_ids TEXT[] COLLATE "C" NOT NULL,
  last_sequence BIGINT NOT NULL CHECK (last_sequence BETWEEN -1 AND 9007199254740991),
  last_observed_at_ms BIGINT CHECK (last_observed_at_ms BETWEEN -62135596800000 AND 253402300799999),
  breach_since_ms BIGINT CHECK (breach_since_ms BETWEEN -62135596800000 AND 253402300799999),
  breach_samples BIGINT NOT NULL CHECK (breach_samples BETWEEN 0 AND 9007199254740991),
  recovery_since_ms BIGINT CHECK (recovery_since_ms BETWEEN -62135596800000 AND 253402300799999),
  recovery_samples BIGINT NOT NULL CHECK (recovery_samples BETWEEN 0 AND 9007199254740991),
  condition TEXT COLLATE "C" NOT NULL CHECK (condition IN ('breach','recovered','hold','unknown')),
  latest_incident_id TEXT COLLATE "C",
  PRIMARY KEY (environment,pool_scope,device_id,rule_key),
  CHECK (public.sedad_alarm_v1_text(device_id) AND public.sedad_alarm_v1_text(rule_key)
    AND public.sedad_alarm_v1_text(policy_id)),
  CHECK (latest_incident_id IS NULL OR public.sedad_alarm_v1_text(latest_incident_id)),
  CONSTRAINT alarm_states_retired_valid CHECK (public.sedad_alarm_v1_retired(retired_policy_ids,policy_id)),
  FOREIGN KEY (environment,pool_scope,device_id,rule_key,policy_id,policy_revision)
    REFERENCES public.alarm_policies(environment,pool_scope,device_id,rule_key,policy_id,revision)
    ON UPDATE NO ACTION ON DELETE NO ACTION,
  FOREIGN KEY (environment,pool_scope,device_id,rule_key,latest_incident_id)
    REFERENCES public.sensor_incidents(environment,pool_scope,device_id,rule_key,incident_id)
    ON UPDATE NO ACTION ON DELETE NO ACTION,
  CHECK ((last_sequence = -1) = (last_observed_at_ms IS NULL)),
  CHECK ((breach_since_ms IS NULL) = (breach_samples = 0)),
  CHECK ((recovery_since_ms IS NULL) = (recovery_samples = 0)),
  CHECK (breach_since_ms IS NULL OR (last_observed_at_ms IS NOT NULL AND breach_since_ms <= last_observed_at_ms)),
  CHECK (recovery_since_ms IS NULL OR (last_observed_at_ms IS NOT NULL AND recovery_since_ms <= last_observed_at_ms)),
  CHECK ((condition = 'breach' AND breach_samples > 0 AND recovery_samples = 0)
    OR (condition = 'recovered' AND recovery_samples > 0 AND breach_samples = 0)
    OR (condition IN ('hold','unknown') AND breach_samples = 0 AND recovery_samples = 0)),
  CHECK (last_observed_at_ms IS NULL OR updated_at_ms >= last_observed_at_ms)
  -- Cross-row ordering/lineage still requires the validated repository.
);

CREATE TABLE public.sensor_incident_transitions (
  schema_version SMALLINT NOT NULL CHECK (schema_version = 1),
  environment TEXT COLLATE "C" NOT NULL CHECK (environment IN ('development','production')),
  pool_scope TEXT COLLATE "C" NOT NULL CHECK (pool_scope = 'sedad-existing-pool'),
  device_id TEXT COLLATE "C" NOT NULL,
  rule_key TEXT COLLATE "C" NOT NULL,
  transition_id TEXT COLLATE "C" NOT NULL,
  incident_id TEXT COLLATE "C" NOT NULL,
  resulting_version BIGINT NOT NULL CHECK (resulting_version BETWEEN 1 AND 3),
  from_status TEXT COLLATE "C" CHECK (from_status IN ('Active','Acknowledged','Resolved','False alarm')),
  to_status TEXT COLLATE "C" NOT NULL CHECK (to_status IN ('Active','Acknowledged','Resolved','False alarm')),
  event_at_ms BIGINT NOT NULL CHECK (event_at_ms BETWEEN -62135596800000 AND 253402300799999),
  actor_id TEXT COLLATE "C",
  actor_snapshot JSONB CHECK (actor_snapshot IS NULL OR jsonb_typeof(actor_snapshot) = 'object'),
  reason TEXT NOT NULL,
  observation_id TEXT COLLATE "C",
  recorded_at_ms BIGINT NOT NULL CHECK (recorded_at_ms BETWEEN -62135596800000 AND 253402300799999),
  idempotency_key TEXT COLLATE "C",
  request_fingerprint TEXT COLLATE "C",
  PRIMARY KEY (environment,pool_scope,device_id,rule_key,transition_id),
  CHECK (public.sedad_alarm_v1_text(device_id) AND public.sedad_alarm_v1_text(rule_key)
    AND public.sedad_alarm_v1_text(transition_id) AND public.sedad_alarm_v1_text(incident_id)),
  CHECK (public.sedad_alarm_v1_reason(reason)),
  CHECK (actor_id IS NULL OR public.sedad_alarm_v1_text(actor_id)),
  CHECK (observation_id IS NULL OR public.sedad_alarm_v1_text(observation_id)),
  CHECK (idempotency_key IS NULL OR public.sedad_alarm_v1_text(idempotency_key)),
  CHECK (actor_snapshot IS NULL OR (public.sedad_alarm_v1_actor(actor_snapshot,environment)
    AND actor_snapshot->>'internalUserId' = actor_id)),
  FOREIGN KEY (environment,pool_scope,device_id,rule_key,incident_id)
    REFERENCES public.sensor_incidents(environment,pool_scope,device_id,rule_key,incident_id)
    ON UPDATE NO ACTION ON DELETE NO ACTION,
  UNIQUE (environment,pool_scope,device_id,rule_key,incident_id,resulting_version),
  CHECK (COALESCE(
    (from_status IS NULL AND to_status = 'Active' AND resulting_version = 1)
    OR (from_status = 'Active' AND to_status IN ('Acknowledged','Resolved','False alarm') AND resulting_version = 2)
    OR (from_status = 'Acknowledged' AND to_status IN ('Resolved','False alarm') AND resulting_version = 3), FALSE)),
  CHECK ((to_status IN ('Acknowledged','False alarm') AND actor_id IS NOT NULL
      AND actor_snapshot IS NOT NULL AND observation_id IS NULL)
    OR (to_status IN ('Active','Resolved') AND actor_id IS NULL
      AND actor_snapshot IS NULL AND observation_id IS NOT NULL)),
  CHECK (recorded_at_ms >= event_at_ms),
  CHECK (COALESCE((idempotency_key IS NULL AND request_fingerprint IS NULL)
    OR (idempotency_key IS NOT NULL AND request_fingerprint IS NOT NULL
      AND to_status IN ('Acknowledged','False alarm')
      AND octet_length(request_fingerprint) = 64 AND request_fingerprint ~ '^[0-9a-f]{64}$'), FALSE))
);
CREATE UNIQUE INDEX sensor_incident_transitions_action_idx
  ON public.sensor_incident_transitions(environment,pool_scope,device_id,rule_key,incident_id,idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Invoker-security guards. Runtime roles have no ownership/trigger privileges.
CREATE FUNCTION public.sedad_alarm_v1_reject_transition_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Alarm transition history is append-only.';
END;
$$;
CREATE TRIGGER alarm_transitions_no_mutation BEFORE UPDATE OR DELETE
  ON public.sensor_incident_transitions FOR EACH ROW
  EXECUTE FUNCTION public.sedad_alarm_v1_reject_transition_mutation();
CREATE TRIGGER alarm_transitions_no_truncate BEFORE TRUNCATE
  ON public.sensor_incident_transitions FOR EACH STATEMENT
  EXECUTE FUNCTION public.sedad_alarm_v1_reject_transition_mutation();

CREATE FUNCTION public.sedad_alarm_v1_protect_policy_update() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF OLD.approval_state = 'Approved' OR NEW.approval_state <> 'Draft' OR
    ROW(NEW.schema_version,NEW.environment,NEW.pool_scope,NEW.device_id,NEW.rule_key,
        NEW.policy_id,NEW.revision,NEW.created_at_ms,NEW.created_actor)
    IS DISTINCT FROM
    ROW(OLD.schema_version,OLD.environment,OLD.pool_scope,OLD.device_id,OLD.rule_key,
        OLD.policy_id,OLD.revision,OLD.created_at_ms,OLD.created_actor) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Alarm policy identity or approved content is immutable.';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER alarm_policies_protect_update BEFORE UPDATE ON public.alarm_policies
  FOR EACH ROW EXECUTE FUNCTION public.sedad_alarm_v1_protect_policy_update();

CREATE FUNCTION public.sedad_alarm_v1_protect_policy_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  -- Only the non-login fixture owner can seed historical Approved test records.
  -- No role, including the owner, can promote a Draft through UPDATE.
  IF NEW.approval_state <> 'Draft' AND current_user <> 'sedad_alarm_migration_owner' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Policy approval is disabled.';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER alarm_policies_protect_insert BEFORE INSERT ON public.alarm_policies
  FOR EACH ROW EXECUTE FUNCTION public.sedad_alarm_v1_protect_policy_insert();

CREATE FUNCTION public.sedad_alarm_v1_retain_policy() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Policy identities, including Drafts, must be retained.';
END; $$;
CREATE TRIGGER alarm_policies_no_delete BEFORE DELETE ON public.alarm_policies
  FOR EACH ROW EXECUTE FUNCTION public.sedad_alarm_v1_retain_policy();
CREATE TRIGGER alarm_policies_no_truncate BEFORE TRUNCATE ON public.alarm_policies
  FOR EACH STATEMENT EXECUTE FUNCTION public.sedad_alarm_v1_retain_policy();
