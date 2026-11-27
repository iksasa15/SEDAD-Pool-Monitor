-- DISPOSABLE TEST FIXTURE ONLY. Not an operational migration or approval path.
-- No thresholds, diagnostic meanings or calibration values are supplied here.
-- These pure, invoker-security helpers validate stored shapes, never authority.
CREATE FUNCTION public.sedad_alarm_v1_text(v text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT COALESCE(v <> '' AND v !~ U&'[\0001-\001F]'
    AND v = btrim(v, U&'\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'), false)
$$;

CREATE FUNCTION public.sedad_alarm_v1_number(v jsonb, integral boolean DEFAULT false, minimum numeric DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE n numeric; f double precision;
BEGIN
  IF jsonb_typeof(v) IS DISTINCT FROM 'number' THEN RETURN false; END IF;
  n := v::text::numeric; f := n::double precision;
  RETURN f NOT IN ('Infinity'::float8, '-Infinity'::float8, 'NaN'::float8)
    AND (minimum IS NULL OR n >= minimum)
    AND (NOT integral OR (n = trunc(n) AND abs(n) <= 9007199254740991));
EXCEPTION WHEN numeric_value_out_of_range OR invalid_text_representation THEN RETURN false;
END; $$;

CREATE FUNCTION public.sedad_alarm_v1_time(v jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
BEGIN
  IF NOT public.sedad_alarm_v1_number(v,true,-62135596800000) THEN RETURN false; END IF;
  RETURN v::text::numeric <= 253402300799999;
END; $$;

CREATE FUNCTION public.sedad_alarm_v1_actor(v jsonb, env text, approval boolean DEFAULT false)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE keys text[] := ARRAY['environment','issuer','subject','internalUserId']; origin text[];
BEGIN
  IF approval THEN keys := keys || ARRAY['roleAtApproval']; END IF;
  IF jsonb_typeof(v) IS DISTINCT FROM 'object' OR NOT v ?& keys OR v - keys <> '{}'::jsonb
    OR v->>'environment' IS DISTINCT FROM env THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_each(v) e WHERE jsonb_typeof(e.value) <> 'string'
    OR NOT public.sedad_alarm_v1_text(e.value #>> '{}')) THEN RETURN false; END IF;
  -- Reject credentials, paths, query strings and fragments. The Phase 1 codec
  -- remains authoritative for complete WHATWG URL canonicalization semantics.
  origin := regexp_match(v->>'issuer','^https://([a-z0-9._~-]+|\[[0-9a-f:.]+\])(:([0-9]{1,5}))?$');
  IF origin IS NULL THEN RETURN false; END IF;
  RETURN origin[3] IS NULL OR (origin[3]::integer <= 65535 AND origin[3]::integer <> 443
    AND origin[3]::integer::text = origin[3]);
END; $$;

CREATE FUNCTION public.sedad_alarm_v1_string_list(v jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
BEGIN
  IF jsonb_typeof(v) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  RETURN NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v) e WHERE jsonb_typeof(e) <> 'string'
    OR NOT public.sedad_alarm_v1_text(e #>> '{}'))
    AND (SELECT count(*) = count(DISTINCT (e #>> '{}') COLLATE "C") FROM jsonb_array_elements(v) e);
END; $$;

CREATE FUNCTION public.sedad_alarm_v1_retired(v text[], active_id text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
BEGIN
  IF v IS NULL OR COALESCE(array_ndims(v),1) <> 1 OR COALESCE(array_lower(v,1),1) <> 1 THEN RETURN false; END IF;
  RETURN NOT EXISTS (SELECT 1 FROM unnest(v) e WHERE NOT public.sedad_alarm_v1_text(e) OR e COLLATE "C" = active_id COLLATE "C")
    AND (SELECT count(*) = count(DISTINCT e COLLATE "C") FROM unnest(v) e);
END; $$;

CREATE FUNCTION public.sedad_alarm_v1_reason(v text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT public.sedad_alarm_v1_text(v) AND
    (SELECT COALESCE(sum(CASE WHEN ascii(c) > 65535 THEN 2 ELSE 1 END),0)
     FROM unnest(string_to_array(v,NULL)) c) <= 1000
$$;

CREATE FUNCTION public.sedad_alarm_v1_proposal(v jsonb, device text, complete boolean)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE keys text[] := ARRAY['id','deviceId','installationId','inputField','inputUnit','outputUnit',
  'scale','offset','inputMin','inputMax','uncertaintyMetres','expiresAt']; e record;
BEGIN
  IF jsonb_typeof(v) IS DISTINCT FROM 'object' OR v - keys <> '{}'::jsonb
    OR (complete AND NOT v ?& keys) THEN RETURN false; END IF;
  FOR e IN SELECT * FROM jsonb_each(v) LOOP
    CASE e.key
      WHEN 'id','deviceId','installationId' THEN
        IF jsonb_typeof(e.value) <> 'string' OR NOT public.sedad_alarm_v1_text(e.value #>> '{}') THEN RETURN false; END IF;
      WHEN 'inputField' THEN IF NOT e.value = ANY(ARRAY['"distance"','"water_depth"']::jsonb[]) THEN RETURN false; END IF;
      WHEN 'inputUnit' THEN IF NOT e.value = ANY(ARRAY['"cm"','"m"']::jsonb[]) THEN RETURN false; END IF;
      WHEN 'outputUnit' THEN IF e.value <> '"m"'::jsonb THEN RETURN false; END IF;
      WHEN 'expiresAt' THEN IF NOT public.sedad_alarm_v1_time(e.value) THEN RETURN false; END IF;
      ELSE IF NOT public.sedad_alarm_v1_number(e.value) THEN RETURN false; END IF;
    END CASE;
  END LOOP;
  RETURN (NOT v ? 'deviceId' OR v->>'deviceId' = device)
    AND (NOT v ? 'scale' OR (v->>'scale')::numeric <> 0)
    AND (NOT v ? 'uncertaintyMetres' OR (v->>'uncertaintyMetres')::numeric >= 0)
    AND (NOT (v ?& ARRAY['inputMin','inputMax']) OR (v->>'inputMin')::numeric < (v->>'inputMax')::numeric);
END; $$;

CREATE FUNCTION public.sedad_alarm_v1_configuration(v jsonb, device text, complete boolean)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE keys text[] := ARRAY['metric','kind','severity','unit','direction','trip','recover',
  'triggerDurationMs','triggerSamples','recoveryDurationMs','recoverySamples','maxSampleGapMs',
  'validDiagnostics','faultDiagnostics','calibrationProposal']; e record; choices jsonb[];
BEGIN
  IF jsonb_typeof(v) IS DISTINCT FROM 'object' OR v - keys <> '{}'::jsonb
    OR (complete AND NOT v ?& keys) THEN RETURN false; END IF;
  FOR e IN SELECT * FROM jsonb_each(v) LOOP
    choices := NULL;
    CASE e.key
      WHEN 'metric' THEN choices := ARRAY['"temperature"','"tds"','"water-level"']::jsonb[];
      WHEN 'kind' THEN choices := ARRAY['"threshold"','"sensor-fault"','"stale"','"missing"']::jsonb[];
      WHEN 'severity' THEN choices := ARRAY['"Warning"','"Danger"']::jsonb[];
      WHEN 'unit' THEN choices := ARRAY['"°C"','"ppm"','"m"']::jsonb[];
      WHEN 'direction' THEN choices := ARRAY['null','"high"','"low"']::jsonb[];
      WHEN 'trip','recover' THEN
        IF e.value <> 'null'::jsonb AND NOT public.sedad_alarm_v1_number(e.value) THEN RETURN false; END IF;
      WHEN 'validDiagnostics','faultDiagnostics' THEN
        IF NOT public.sedad_alarm_v1_string_list(e.value) THEN RETURN false; END IF;
      WHEN 'calibrationProposal' THEN
        IF e.value <> 'null'::jsonb AND NOT public.sedad_alarm_v1_proposal(e.value,device,complete) THEN RETURN false; END IF;
      ELSE
        IF NOT public.sedad_alarm_v1_number(e.value,true,
          CASE WHEN e.key IN ('triggerSamples','recoverySamples','maxSampleGapMs') THEN 1 ELSE 0 END)
          THEN RETURN false; END IF;
    END CASE;
    IF choices IS NOT NULL AND NOT e.value = ANY(choices) THEN RETURN false; END IF;
  END LOOP;
  IF complete THEN
    IF v->>'unit' <> (CASE v->>'metric' WHEN 'temperature' THEN '°C' WHEN 'tds' THEN 'ppm' ELSE 'm' END)
      OR jsonb_array_length(v->'validDiagnostics') = 0
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(v->'validDiagnostics') a
        JOIN jsonb_array_elements(v->'faultDiagnostics') b ON a = b) THEN RETURN false; END IF;
    IF v->>'kind' = 'threshold' AND (
      v->'trip' = 'null'::jsonb OR v->'recover' = 'null'::jsonb OR v->'direction' = 'null'::jsonb
      OR (CASE WHEN v->>'direction' = 'high' THEN (v->>'recover')::numeric >= (v->>'trip')::numeric
        ELSE (v->>'recover')::numeric <= (v->>'trip')::numeric END)
      OR (v->>'metric' = 'water-level' AND v->'calibrationProposal' = 'null'::jsonb)) THEN RETURN false; END IF;
  END IF;
  RETURN true;
END; $$;

CREATE FUNCTION public.sedad_alarm_v1_calibration(v jsonb, config jsonb, device text, env text,
  approved_actor jsonb, approved_ms bigint, reference text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE extra text[] := ARRAY['schemaVersion','approvedBy','approvedAt','approvalActor','approvalReference']; proposed jsonb;
BEGIN
  proposed := config->'calibrationProposal';
  IF proposed = 'null'::jsonb OR proposed IS NULL THEN RETURN v IS NULL; END IF;
  IF v IS NULL OR jsonb_typeof(v) <> 'object' OR NOT v ?& extra THEN RETURN false; END IF;
  RETURN COALESCE(public.sedad_alarm_v1_proposal(v-extra,device,true) AND v-extra = proposed
    AND v->'schemaVersion' = '1'::jsonb AND v->'approvalActor' = approved_actor
    AND public.sedad_alarm_v1_actor(v->'approvalActor',env,true)
    AND v->>'approvedBy' = approved_actor->>'internalUserId'
    AND public.sedad_alarm_v1_time(v->'approvedAt')
    AND (v->>'approvedAt')::bigint = approved_ms
    AND v->>'approvalReference' = reference
    AND (proposed->>'expiresAt')::numeric > approved_ms,false);
END; $$;
