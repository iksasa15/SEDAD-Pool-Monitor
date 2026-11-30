-- DISPOSABLE SYNTHETIC FIXTURE ONLY. Not registered with Drizzle or migrations.
-- Complete source-shaped prerequisites; no operational migration is read/executed.
CREATE TABLE pool_devices (
  id text PRIMARY KEY, name text NOT NULL, type text NOT NULL, status text NOT NULL,
  last_seen timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE users (
  id text PRIMARY KEY, name text NOT NULL, email text NOT NULL, role text NOT NULL,
  phone text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE pi_device_associations (
  pi_device_id text PRIMARY KEY REFERENCES pool_devices(id),
  camera_device_id text NOT NULL UNIQUE REFERENCES pool_devices(id),
  safety_net_device_id text NOT NULL UNIQUE REFERENCES pool_devices(id),
  CHECK(pi_device_id<>camera_device_id AND pi_device_id<>safety_net_device_id AND camera_device_id<>safety_net_device_id)
);
CREATE ROLE sedad_motor_owner NOLOGIN;
CREATE ROLE sedad_motor_reader LOGIN;
CREATE ROLE sedad_motor_writer LOGIN;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE TEMPORARY ON DATABASE sedad_motor_disposable FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO sedad_motor_reader,sedad_motor_writer;

CREATE FUNCTION sedad_motor_id(v text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
 SELECT COALESCE(v COLLATE "C" ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$',false)
$$;
CREATE FUNCTION sedad_motor_u64(v text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
 SELECT COALESCE(v COLLATE "C" ~ '^(0|[1-9][0-9]{0,19})$'
 AND (length(v)<20 OR v COLLATE "C"<='18446744073709551615'),false)
$$;
CREATE FUNCTION sedad_motor_keys(v jsonb, expected text[]) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
 IF jsonb_typeof(v) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
 RETURN COALESCE((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(v) AS k)
   = (SELECT array_agg(k ORDER BY k) FROM unnest(expected) AS k),false);
END $$;
CREATE FUNCTION sedad_motor_tick(v jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
 IF jsonb_typeof(v) IS DISTINCT FROM 'number' OR v::text !~ '^(0|[1-9][0-9]*)$' THEN RETURN false; END IF;
 RETURN (v::text)::numeric BETWEEN 0 AND 9007199254740991;
END $$;
CREATE FUNCTION sedad_motor_command(v jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE s jsonb; k text;
BEGIN
 IF NOT sedad_motor_keys(v,ARRAY['target','piDeviceId','actor','sessionId','bootId','generation','version','state'])
 OR NOT sedad_motor_keys(v->'target',ARRAY['environment','poolScope','safetyNetDeviceId'])
 OR NOT sedad_motor_keys(v->'actor',ARRAY['kind','id','environment','poolScope'])
 OR v->'actor'->>'kind' IS DISTINCT FROM 'USER'
 OR NOT sedad_motor_tick(v->'version') OR (v->>'version')::numeric<1 THEN RETURN false; END IF;
 FOREACH k IN ARRAY ARRAY['piDeviceId','sessionId','bootId','generation'] LOOP
   IF jsonb_typeof(v->k) IS DISTINCT FROM 'string' THEN RETURN false; END IF;
 END LOOP;
 IF NOT sedad_motor_id(v->>'piDeviceId') OR NOT sedad_motor_id(v->>'sessionId')
 OR NOT sedad_motor_id(v->>'bootId') OR NOT sedad_motor_u64(v->>'generation') THEN RETURN false; END IF;
 FOREACH k IN ARRAY ARRAY['environment','poolScope','safetyNetDeviceId'] LOOP
   IF jsonb_typeof(v->'target'->k) IS DISTINCT FROM 'string'
     OR NOT sedad_motor_id(v->'target'->>k) THEN RETURN false; END IF;
 END LOOP;
 IF jsonb_typeof(v->'actor'->'id') IS DISTINCT FROM 'string' OR NOT sedad_motor_id(v->'actor'->>'id')
 OR v->'actor'->'environment' IS DISTINCT FROM v->'target'->'environment'
 OR v->'actor'->'poolScope' IS DISTINCT FROM v->'target'->'poolScope' THEN RETURN false; END IF;
 s:=v->'state';
 IF NOT sedad_motor_keys(s,ARRAY['simulationOnly','id','deliveryId','action','status','createdAtTick',
   'updatedAtTick','expiresAtTick','outcome','reason']) OR s->'simulationOnly' IS DISTINCT FROM 'true'::jsonb THEN RETURN false; END IF;
 FOREACH k IN ARRAY ARRAY['id','deliveryId'] LOOP
   IF jsonb_typeof(s->k) IS DISTINCT FROM 'string' OR NOT sedad_motor_id(s->>k) THEN RETURN false; END IF;
 END LOOP;
 IF NOT sedad_motor_tick(s->'createdAtTick') OR NOT sedad_motor_tick(s->'updatedAtTick')
 OR NOT sedad_motor_tick(s->'expiresAtTick') THEN RETURN false; END IF;
 RETURN COALESCE(s->>'action' IN ('RAISE','LOWER','STOP')
 AND s->>'status' IN ('PENDING','ACCEPTED','EXECUTING','CONFIRMED','FAILED','EXPIRED')
 AND (s->>'createdAtTick')::numeric< (s->>'expiresAtTick')::numeric
 AND (s->>'updatedAtTick')::numeric>= (s->>'createdAtTick')::numeric
 AND (s->'reason'='null'::jsonb OR jsonb_typeof(s->'reason')='string' AND sedad_motor_id(s->>'reason'))
 AND NOT(s->>'action'='STOP' AND s->>'status'='EXECUTING')
 AND (s->>'status' NOT IN ('ACCEPTED','EXECUTING') OR (s->>'updatedAtTick')::numeric<(s->>'expiresAtTick')::numeric)
 AND (s->>'status'<>'EXPIRED' OR (s->>'updatedAtTick')::numeric>=(s->>'expiresAtTick')::numeric)
 AND s->>'outcome'=CASE WHEN s->>'status'<>'CONFIRMED' THEN 'UNKNOWN'
   WHEN s->>'action'='STOP' THEN 'OUTPUTS_DISABLED'
   WHEN s->>'action'='RAISE' THEN 'VERIFIED_RAISED' ELSE 'VERIFIED_LOWERED' END,false);
END $$;
CREATE TABLE motor_control_states (
 environment text NOT NULL CHECK(sedad_motor_id(environment)),
 pool_scope text NOT NULL CHECK(sedad_motor_id(pool_scope)),
 safety_net_device_id text NOT NULL REFERENCES pool_devices(id) ON DELETE RESTRICT CHECK(sedad_motor_id(safety_net_device_id)),
 row_version bigint NOT NULL DEFAULT 1 CHECK(row_version BETWEEN 1 AND 9007199254740991),
 counter bigint NOT NULL CHECK(counter BETWEEN 0 AND 9007199254740991),
 last_tick bigint NOT NULL CHECK(last_tick BETWEEN 0 AND 9007199254740991),
 runtime_epoch text NOT NULL CHECK(sedad_motor_id(runtime_epoch)),
 executor_incarnation text NOT NULL CHECK(executor_incarnation COLLATE "C" ~ '^[0-9a-f]{64}$'),
 storage_fenced boolean NOT NULL DEFAULT true,
 controller_journal jsonb CHECK(controller_journal IS NULL OR
   sedad_motor_keys(controller_journal,ARRAY['initialBootId','initialTick','limits','steps'])
   AND jsonb_typeof(controller_journal->'initialBootId')='string'
   AND sedad_motor_id(controller_journal->>'initialBootId')
   AND sedad_motor_tick(controller_journal->'initialTick')
   AND sedad_motor_keys(controller_journal->'limits',ARRAY['sessionMs','heartbeatMs','grantMs','maxRecords'])
   AND jsonb_typeof(controller_journal->'steps')='array'
   AND octet_length(controller_journal::text)<=8388608),
 PRIMARY KEY(environment,pool_scope,safety_net_device_id)
);
CREATE TABLE motor_control_sessions (
 environment text NOT NULL, pool_scope text NOT NULL, safety_net_device_id text NOT NULL,
 session_id text NOT NULL CHECK(sedad_motor_id(session_id)),
 pi_device_id text NOT NULL REFERENCES pool_devices(id) ON DELETE RESTRICT CHECK(sedad_motor_id(pi_device_id)),
 boot_id text NOT NULL CHECK(sedad_motor_id(boot_id)),
 generation text NOT NULL CHECK(sedad_motor_u64(generation)),
 active boolean NOT NULL,
 uart_sequence text NOT NULL CHECK(sedad_motor_u64(uart_sequence)),
 event_sequence text NOT NULL CHECK(sedad_motor_u64(event_sequence)),
 payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object' AND octet_length(payload::text)<=524288),
 PRIMARY KEY(environment,pool_scope,safety_net_device_id,session_id),
 FOREIGN KEY(environment,pool_scope,safety_net_device_id)
 REFERENCES motor_control_states ON DELETE RESTRICT,
 UNIQUE(environment,pool_scope,safety_net_device_id,boot_id,generation),
 UNIQUE(environment,pool_scope,safety_net_device_id,session_id,pi_device_id,boot_id,generation),
 CHECK(sedad_motor_keys(payload,ARRAY['id','piDeviceId','bootId','generation','active','grant','uartSequence','eventSequence'])),
 CHECK(payload->'id'=to_jsonb(session_id) AND payload->'piDeviceId'=to_jsonb(pi_device_id)
   AND payload->'bootId'=to_jsonb(boot_id) AND payload->'generation'=to_jsonb(generation)
   AND payload->'active'=to_jsonb(active) AND payload->'uartSequence'=to_jsonb(uart_sequence)
   AND payload->'eventSequence'=to_jsonb(event_sequence)),
 CHECK(COALESCE(sedad_motor_keys(payload->'grant',ARRAY['type','v','kind','bootId','generation','sessionId',
   'grantId','challengeId','expiresAtTick','heartbeatUntilTick','sessionUntilTick'])
   AND payload->'grant'->'type'='"control"'::jsonb AND payload->'grant'->'v'='1'::jsonb
   AND payload->'grant'->'kind'='"grant"'::jsonb
   AND payload->'grant'->'bootId'=to_jsonb(boot_id) AND payload->'grant'->'generation'=to_jsonb(generation)
   AND payload->'grant'->'sessionId'=to_jsonb(session_id)
   AND jsonb_typeof(payload->'grant'->'grantId')='string' AND sedad_motor_id(payload->'grant'->>'grantId')
   AND jsonb_typeof(payload->'grant'->'challengeId')='string' AND sedad_motor_id(payload->'grant'->>'challengeId')
   AND sedad_motor_tick(payload->'grant'->'expiresAtTick') AND sedad_motor_tick(payload->'grant'->'heartbeatUntilTick')
   AND sedad_motor_tick(payload->'grant'->'sessionUntilTick')
   AND (payload->'grant'->>'expiresAtTick')::numeric<=(payload->'grant'->>'heartbeatUntilTick')::numeric
   AND (payload->'grant'->>'heartbeatUntilTick')::numeric<=(payload->'grant'->>'sessionUntilTick')::numeric,false))
);
CREATE UNIQUE INDEX motor_one_active_session ON motor_control_sessions(environment,pool_scope,safety_net_device_id) WHERE active;
CREATE TABLE motor_commands (
 environment text NOT NULL, pool_scope text NOT NULL, safety_net_device_id text NOT NULL,
 command_id text NOT NULL CHECK(sedad_motor_id(command_id)),
 delivery_id text NOT NULL CHECK(sedad_motor_id(delivery_id)),
 session_id text NOT NULL, pi_device_id text NOT NULL, boot_id text NOT NULL, generation text NOT NULL,
 actor_user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 action text NOT NULL CHECK(action IN ('RAISE','LOWER','STOP')),
 status text NOT NULL CHECK(status IN ('PENDING','ACCEPTED','EXECUTING','CONFIRMED','FAILED','EXPIRED')),
 version bigint NOT NULL CHECK(version BETWEEN 1 AND 9007199254740991),
 payload jsonb NOT NULL CHECK(sedad_motor_command(payload) AND octet_length(payload::text)<=524288),
 idempotency_key text NOT NULL CHECK(sedad_motor_id(idempotency_key)),
 request_fingerprint text NOT NULL CHECK(octet_length(request_fingerprint) BETWEEN 1 AND 8192),
 creation_receipt jsonb NOT NULL CHECK(sedad_motor_keys(creation_receipt,ARRAY['simulationOnly','command'])
   AND creation_receipt->'simulationOnly'='true'::jsonb AND sedad_motor_command(creation_receipt->'command')),
 PRIMARY KEY(environment,pool_scope,safety_net_device_id,command_id),
 FOREIGN KEY(environment,pool_scope,safety_net_device_id,session_id,pi_device_id,boot_id,generation)
 REFERENCES motor_control_sessions(environment,pool_scope,safety_net_device_id,session_id,pi_device_id,boot_id,generation) ON DELETE RESTRICT,
 UNIQUE(environment,pool_scope,safety_net_device_id,delivery_id),
 UNIQUE(environment,pool_scope,safety_net_device_id,actor_user_id,idempotency_key),
 UNIQUE(environment,pool_scope,safety_net_device_id,command_id,session_id),
 CHECK(payload->'target'=jsonb_build_object('environment',environment,'poolScope',pool_scope,'safetyNetDeviceId',safety_net_device_id)
 AND payload->'state'->'id'=to_jsonb(command_id) AND payload->'state'->'deliveryId'=to_jsonb(delivery_id)
 AND payload->'actor'->'id'=to_jsonb(actor_user_id) AND payload->'sessionId'=to_jsonb(session_id)
 AND payload->'piDeviceId'=to_jsonb(pi_device_id) AND payload->'bootId'=to_jsonb(boot_id)
 AND payload->'generation'=to_jsonb(generation) AND payload->'state'->'status'=to_jsonb(status)
 AND payload->'state'->'action'=to_jsonb(action) AND payload->'version'=to_jsonb(version))
);
CREATE UNIQUE INDEX motor_one_outstanding_movement ON motor_commands(environment,pool_scope,safety_net_device_id)
 WHERE action IN ('RAISE','LOWER') AND status IN ('PENDING','ACCEPTED','EXECUTING');
CREATE INDEX motor_commands_listing ON motor_commands(environment,pool_scope,safety_net_device_id,command_id);
CREATE TABLE motor_command_events (
 environment text NOT NULL, pool_scope text NOT NULL, safety_net_device_id text NOT NULL,
 event_id text NOT NULL CHECK(sedad_motor_id(event_id)),
 ordinal bigint NOT NULL CHECK(ordinal BETWEEN 1 AND 9007199254740991),
 command_id text NOT NULL, session_id text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('CREATED','STATE_CHANGED','DEVICE_EVENT')),
 payload jsonb NOT NULL CHECK(sedad_motor_keys(payload,ARRAY['id','commandId','kind','atTick','from','to','reason','deviceEventId'])
   AND sedad_motor_tick(payload->'atTick')),
 device_event_id text CHECK(device_event_id IS NULL OR sedad_motor_id(device_event_id)),
 device_event_sequence text CHECK(device_event_sequence IS NULL OR sedad_motor_u64(device_event_sequence) AND device_event_sequence<>'0'),
 device_fingerprint text CHECK(device_fingerprint IS NULL OR octet_length(device_fingerprint) BETWEEN 1 AND 8192),
 device_receipt jsonb,
 PRIMARY KEY(environment,pool_scope,safety_net_device_id,event_id),
 FOREIGN KEY(environment,pool_scope,safety_net_device_id,command_id,session_id)
 REFERENCES motor_commands(environment,pool_scope,safety_net_device_id,command_id,session_id) ON DELETE RESTRICT,
 UNIQUE(environment,pool_scope,safety_net_device_id,ordinal),
 CHECK(payload->'id'=to_jsonb(event_id) AND payload->'commandId'=to_jsonb(command_id) AND payload->'kind'=to_jsonb(kind)),
 CHECK(COALESCE(payload->>'to' IN ('PENDING','ACCEPTED','EXECUTING','CONFIRMED','FAILED','EXPIRED')
   AND (kind='CREATED' AND payload->'from'='null'::jsonb OR kind<>'CREATED'
     AND payload->>'from' IN ('PENDING','ACCEPTED','EXECUTING','CONFIRMED','FAILED','EXPIRED'))
   AND (payload->'reason'='null'::jsonb OR jsonb_typeof(payload->'reason')='string' AND sedad_motor_id(payload->>'reason')),false)),
 CHECK((kind='DEVICE_EVENT' AND device_event_id IS NOT NULL AND device_event_sequence IS NOT NULL
   AND device_fingerprint IS NOT NULL AND device_receipt IS NOT NULL
   AND sedad_motor_keys(device_receipt,ARRAY['simulationOnly','command'])
   AND device_receipt->'simulationOnly'='true'::jsonb AND sedad_motor_command(device_receipt->'command')
   AND payload->'deviceEventId'=to_jsonb(device_event_id))
 OR (kind<>'DEVICE_EVENT' AND device_event_id IS NULL AND device_event_sequence IS NULL
   AND device_fingerprint IS NULL AND device_receipt IS NULL AND payload->'deviceEventId'='null'::jsonb))
);
CREATE UNIQUE INDEX motor_device_event_unique ON motor_command_events(environment,pool_scope,safety_net_device_id,device_event_id) WHERE device_event_id IS NOT NULL;
CREATE UNIQUE INDEX motor_device_sequence_unique ON motor_command_events(environment,pool_scope,safety_net_device_id,session_id,device_event_sequence) WHERE device_event_id IS NOT NULL;
CREATE INDEX motor_command_history ON motor_command_events(environment,pool_scope,safety_net_device_id,command_id,ordinal);

CREATE FUNCTION sedad_motor_protect_command() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   IF NEW.version<>1 OR NEW.creation_receipt->'command' IS DISTINCT FROM NEW.payload
   OR NEW.status<>(CASE WHEN NEW.action='STOP' THEN 'CONFIRMED' ELSE 'PENDING' END)
   OR NEW.payload->'state'->'createdAtTick' IS DISTINCT FROM NEW.payload->'state'->'updatedAtTick'
   OR NEW.payload->'state'->'reason' IS DISTINCT FROM 'null'::jsonb THEN
     RAISE EXCEPTION 'invalid initial motor command' USING ERRCODE='23514'; END IF;
 ELSE
   IF to_jsonb(NEW)-ARRAY['payload','version','status'] IS DISTINCT FROM to_jsonb(OLD)-ARRAY['payload','version','status']
   OR NEW.payload-ARRAY['state','version'] IS DISTINCT FROM OLD.payload-ARRAY['state','version']
   OR (NEW.payload->'state')-ARRAY['status','updatedAtTick','outcome','reason']
      IS DISTINCT FROM (OLD.payload->'state')-ARRAY['status','updatedAtTick','outcome','reason']
   OR NEW.version<>OLD.version+1 OR NOT (
     OLD.status='PENDING' AND NEW.status IN ('ACCEPTED','FAILED','EXPIRED')
     OR OLD.status='ACCEPTED' AND NEW.status IN ('EXECUTING','FAILED')
     OR OLD.status='EXECUTING' AND NEW.status='FAILED'
   ) OR (NEW.payload->'state'->>'updatedAtTick')::numeric<(OLD.payload->'state'->>'updatedAtTick')::numeric THEN
     -- No physical-endpoint reporting exists in Stage 2. Never add CONFIRMED movement here.
     RAISE EXCEPTION 'immutable command or invalid transition' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER motor_command_protection BEFORE INSERT OR UPDATE ON motor_commands FOR EACH ROW EXECUTE FUNCTION sedad_motor_protect_command();
CREATE FUNCTION sedad_motor_protect_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c motor_commands%ROWTYPE;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'append only motor history' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT c FROM public.motor_commands WHERE environment=NEW.environment AND pool_scope=NEW.pool_scope
   AND safety_net_device_id=NEW.safety_net_device_id AND command_id=NEW.command_id;
 IF NEW.kind='DEVICE_EVENT' AND (NEW.device_receipt->'command' IS DISTINCT FROM c.payload
   OR (NEW.device_fingerprint::jsonb)->'frame'->>'eventId' IS DISTINCT FROM NEW.device_event_id
   OR (NEW.device_fingerprint::jsonb)->'frame'->>'sequence' IS DISTINCT FROM NEW.device_event_sequence) THEN
   RAISE EXCEPTION 'contradictory device receipt' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER motor_event_insert BEFORE INSERT ON motor_command_events FOR EACH ROW EXECUTE FUNCTION sedad_motor_protect_event();
CREATE TRIGGER motor_event_immutable BEFORE UPDATE OR DELETE ON motor_command_events FOR EACH ROW EXECUTE FUNCTION sedad_motor_protect_event();
CREATE TRIGGER motor_event_no_truncate BEFORE TRUNCATE ON motor_command_events FOR EACH STATEMENT EXECUTE FUNCTION sedad_motor_protect_event();

ALTER TABLE motor_control_states OWNER TO sedad_motor_owner;
ALTER TABLE motor_control_sessions OWNER TO sedad_motor_owner;
ALTER TABLE motor_commands OWNER TO sedad_motor_owner;
ALTER TABLE motor_command_events OWNER TO sedad_motor_owner;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO sedad_motor_writer,sedad_motor_reader,sedad_motor_owner;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO sedad_motor_reader,sedad_motor_writer;
-- FOR SHARE on prerequisites requires UPDATE privilege. Restrict to immutable ID
-- columns, and reject all actual prerequisite writes with a trigger.
GRANT UPDATE(id) ON pool_devices TO sedad_motor_writer;
GRANT UPDATE(pi_device_id) ON pi_device_associations TO sedad_motor_writer;
CREATE FUNCTION sedad_motor_fixed_prerequisite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'test prerequisites are immutable to runtime' USING ERRCODE='42501'; END $$;
CREATE TRIGGER motor_devices_fixed BEFORE UPDATE OR DELETE ON pool_devices FOR EACH ROW EXECUTE FUNCTION sedad_motor_fixed_prerequisite();
CREATE TRIGGER motor_associations_fixed BEFORE UPDATE OR DELETE ON pi_device_associations FOR EACH ROW EXECUTE FUNCTION sedad_motor_fixed_prerequisite();
REVOKE ALL ON FUNCTION sedad_motor_fixed_prerequisite() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sedad_motor_fixed_prerequisite() TO sedad_motor_writer;
GRANT INSERT,UPDATE ON motor_control_states,motor_control_sessions,motor_commands TO sedad_motor_writer;
GRANT INSERT ON motor_command_events TO sedad_motor_writer;
