-- Validated ONLY with synthetic disposable PostgreSQL. NOT operationally authorized.
-- READ-ONLY INSPECTION, NOT A MIGRATION OR REPAIR.
-- Requires separately authorized target/role and psql -X. No connection, password,
-- environment-file loading, shell, export, application-row or write commands.
-- Required psql variables: inspection_authorized=true, expected_database,
-- target_environment=development|production. These are operator acknowledgments,
-- NOT authentication or evidence of which environment a server actually hosts.
-- Default: discover migration-table metadata only. To read applied records,
-- explicitly set BOTH history_schema and history_table to a confirmed relation.
-- Only plain local tables with expected built-in columns and no RLS are read.
-- No assumption that Publish uses the installed ORM migrator's default ledger.
\set ON_ERROR_STOP on
\pset pager off
-- PostgreSQL 16 \quit accepts no exit code. Refusals may return zero: callers
-- MUST require the final completion marker and final ROLLBACK, not exit status alone.
\if :{?inspection_authorized}
\else
  \echo 'STOP: separate inspection authorization must be acknowledged.'
  \quit
\endif
\if :inspection_authorized
\else
  \echo 'STOP: inspection authorization was not acknowledged.'
  \quit
\endif
\if :{?expected_database}
\else
  \echo 'STOP: an explicitly approved database name is required.'
  \quit
\endif
\if :{?target_environment}
\else
  \echo 'STOP: the approved environment label is required.'
  \quit
\endif
\if :{?history_schema}
\else
  \set history_schema ''
\endif
\if :{?history_table}
\else
  \set history_table ''
\endif

BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '1s';
SET LOCAL idle_in_transaction_session_timeout = '60s';

SELECT current_setting('transaction_read_only') = 'on'
  AND current_setting('transaction_isolation') = 'repeatable read'
  AND current_database() = :'expected_database'
  AND :'target_environment' IN ('development','production')
  AND ((:'history_schema' = '' AND :'history_table' = '')
    OR (:'history_schema' <> '' AND :'history_table' <> '')) AS approved_target
\gset sedad_
\if :sedad_approved_target
\else
  ROLLBACK;
  \echo 'STOP: database/environment/history-selection guard failed.'
  \quit
\endif

SELECT current_database() AS database_name, current_user AS inspection_role,
  current_setting('server_version') AS server_version,
  current_setting('transaction_read_only') AS transaction_read_only,
  current_setting('transaction_isolation') AS transaction_isolation,
  current_setting('statement_timeout') AS statement_timeout,
  current_setting('lock_timeout') AS lock_timeout,
  current_setting('idle_in_transaction_session_timeout') AS idle_transaction_timeout,
  :'target_environment' AS operator_supplied_environment_label;

-- A missing default-name candidate does NOT prove that no custom ledger exists.
SELECT n.nspname AS history_schema, c.relname AS history_table, c.relkind,
  c.relrowsecurity, c.relispartition,
  CASE
    WHEN c.relkind <> 'r' OR c.relispartition THEN 'NOT_A_PLAIN_LOCAL_TABLE'
    WHEN c.relrowsecurity THEN 'RLS_REQUIRES_MANUAL_REVIEW'
    WHEN NOT has_schema_privilege(n.oid,'USAGE')
      OR NOT has_table_privilege(c.oid,'SELECT') THEN 'INSUFFICIENT_PRIVILEGE'
    WHEN (SELECT count(*) FROM pg_attribute a WHERE a.attrelid=c.oid
      AND a.attnum>0 AND NOT a.attisdropped AND a.attgenerated=''
      AND ((a.attname='id' AND a.atttypid IN (20,23))
        OR (a.attname='hash' AND a.atttypid IN (25,1043))
        OR (a.attname='created_at' AND a.atttypid=20))) <> 3 THEN 'UNEXPECTED_COLUMN_SHAPE'
    WHEN n.nspname <> :'history_schema' OR c.relname <> :'history_table'
      THEN 'DISCOVERY_ONLY_NOT_SELECTED'
    ELSE 'ELIGIBLE_FOR_SELECTED_READ'
  END AS inspection_coverage
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
  AND (c.relname='__drizzle_migrations'
    OR (n.nspname=:'history_schema' AND c.relname=:'history_table'))
ORDER BY n.nspname,c.relname;

SELECT n.nspname AS history_schema,c.relname AS history_table,a.attname AS column_name,
  format_type(a.atttypid,a.atttypmod) AS data_type,a.attnotnull,a.attgenerated
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
  AND (c.relname='__drizzle_migrations'
    OR (n.nspname=:'history_schema' AND c.relname=:'history_table'))
ORDER BY n.nspname,c.relname,a.attnum;

SELECT CASE WHEN :'history_schema'='' THEN 'METADATA_ONLY: no history rows requested'
  WHEN NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=:'history_schema' AND c.relname=:'history_table')
    THEN 'SELECTED_RELATION_NOT_FOUND: do not infer database is unmigrated'
  ELSE 'Selected relation exists; row retrieval requires ELIGIBLE_FOR_SELECTED_READ above'
  END AS history_selection_status;

-- The only generated commands are SELECTs. Identifiers/labels are quoted using
-- format %I/%L, never interpolated as executable SQL. ONLY avoids inherited
-- relations; views, foreign/partitioned tables, RLS and unexpected types are skipped.
-- created_at is a JOURNAL watermark in the installed ORM, not the execution time.
SELECT format($inspection$
WITH source_entries(tag,expected_ms,sha256,registered) AS (
  VALUES
  ('0000_records_baseline',1792189775868::bigint,'f6768653644d64ccd5ff284d1733f1da3b94f2ba87fdd1bb185d72b4a6930ccc',true),
  ('0001_yummy_doctor_strange',1794736641963::bigint,'af1edea88bf45068f83594124f13883a24dc8da8b5214964b4bdef2e45407bfe',true),
  ('0001_pi_device_associations',NULL::bigint,'5732e3e303b5fb7ede0a2e7bf84fbcf2f44ed5d5c9ece52df3aa6f495174c8a3',false),
  ('0002_scoped_access_grants',NULL::bigint,'4976dff4013ea91dff3b3389e51fa9aafea4060715104e8d0654aa92bad80257',false)
), observed AS (
  SELECT id,hash,created_at FROM ONLY %1$I.%2$I
)
SELECT %3$L AS migration_relation,o.id::text AS record_id,o.created_at::text AS journal_watermark_ms,o.hash,
  CASE
    WHEN EXISTS(SELECT 1 FROM source_entries s WHERE s.registered
      AND s.sha256=o.hash AND s.expected_ms=o.created_at) THEN 'EXACT_REGISTERED_SOURCE_PAIR'
    WHEN EXISTS(SELECT 1 FROM source_entries s WHERE NOT s.registered AND s.sha256=o.hash)
      THEN 'STANDALONE_SOURCE_HASH_NOT_REGISTERED'
    WHEN EXISTS(SELECT 1 FROM source_entries s WHERE s.sha256=o.hash)
      THEN 'SOURCE_HASH_WITH_DIFFERENT_WATERMARK'
    WHEN EXISTS(SELECT 1 FROM source_entries s WHERE s.expected_ms=o.created_at)
      THEN 'KNOWN_WATERMARK_WITH_DIFFERENT_HASH'
    ELSE 'UNKNOWN_SOURCE_HISTORY'
  END AS source_comparison,
  (SELECT string_agg(s.tag,', ' ORDER BY s.tag) FROM source_entries s WHERE s.sha256=o.hash) AS source_hash_matches,
  count(*) OVER(PARTITION BY o.hash) AS same_hash_record_count,
  count(*) OVER(PARTITION BY o.created_at) AS same_watermark_record_count,
  max(o.created_at) OVER() > 1794736641963::bigint AS watermark_newer_than_source
FROM observed o ORDER BY o.created_at NULLS FIRST,o.id;
SELECT %3$L AS migration_relation,count(*)::text AS applied_record_count,
  min(created_at)::text AS minimum_journal_watermark_ms,
  max(created_at)::text AS maximum_journal_watermark_ms
FROM ONLY %1$I.%2$I;
WITH expected(tag,expected_ms,sha256) AS (
  VALUES
  ('0000_records_baseline',1792189775868::bigint,'f6768653644d64ccd5ff284d1733f1da3b94f2ba87fdd1bb185d72b4a6930ccc'),
  ('0001_yummy_doctor_strange',1794736641963::bigint,'af1edea88bf45068f83594124f13883a24dc8da8b5214964b4bdef2e45407bfe')
)
SELECT tag AS registered_source_tag,expected_ms::text AS expected_journal_watermark_ms,
  (SELECT count(*)::text FROM ONLY %1$I.%2$I h
    WHERE h.hash=e.sha256 AND h.created_at=e.expected_ms) AS exact_pair_record_count
FROM expected e ORDER BY expected_ms;
$inspection$,n.nspname,c.relname,n.nspname||'.'||c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname=:'history_schema' AND c.relname=:'history_table'
  AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
  AND c.relkind='r' AND NOT c.relispartition AND NOT c.relrowsecurity
  AND has_schema_privilege(n.oid,'USAGE') AND has_table_privilege(c.oid,'SELECT')
  AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid=c.oid
    AND a.attnum>0 AND NOT a.attisdropped AND a.attgenerated=''
    AND ((a.attname='id' AND a.atttypid IN (20,23))
      OR (a.attname='hash' AND a.atttypid IN (25,1043))
      OR (a.attname='created_at' AND a.atttypid=20)))=3
\gexec

-- Metadata only below: no SELECTs from application tables.
\set sedad_relations '{app_seed_markers,emergency_contacts,family_members,notification_preferences,pool_alerts,pool_devices,pool_sensor_readings,users,esp32_telemetry,pi_device_associations,safety_net_activity,user_access_grants,scoped_access_grants,alarm_policies,alarm_rule_states,sensor_incidents,sensor_incident_transitions}'

WITH wanted AS (SELECT unnest(:'sedad_relations'::text[]) AS name)
SELECT w.name AS expected_public_object,c.oid IS NOT NULL AS exists_in_public,
  c.relkind,c.relrowsecurity,pg_get_userbyid(c.relowner) AS object_owner
FROM wanted w LEFT JOIN pg_namespace n ON n.nspname='public'
LEFT JOIN pg_class c ON c.relnamespace=n.oid AND c.relname=w.name ORDER BY w.name;

-- Detect a non-public creation/search_path history rather than treating it as absence.
SELECT n.nspname AS other_schema,c.relname,c.relkind
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE c.relname=ANY(:'sedad_relations'::text[]) AND n.nspname <> 'public'
  AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
ORDER BY n.nspname,c.relname;

SELECT c.relname AS table_name,a.attnum,a.attname AS column_name,
  format_type(a.atttypid,a.atttypmod) AS data_type,a.attnotnull,
  pg_get_expr(d.adbin,d.adrelid) AS default_expression,a.attidentity,a.attgenerated
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
WHERE n.nspname='public' AND c.relname=ANY(:'sedad_relations'::text[])
ORDER BY c.relname,a.attnum;

SELECT c.relname AS table_name,k.conname,k.contype,k.convalidated,k.condeferrable,k.condeferred,
  pg_get_constraintdef(k.oid,true) AS constraint_definition
FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid
JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relname=ANY(:'sedad_relations'::text[])
ORDER BY c.relname,k.contype,k.conname;

SELECT c.relname AS table_name,i.relname AS index_name,x.indisunique,x.indisprimary,
  x.indisvalid,x.indisready,pg_get_indexdef(x.indexrelid) AS index_definition
FROM pg_index x JOIN pg_class c ON c.oid=x.indrelid
JOIN pg_class i ON i.oid=x.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relname=ANY(:'sedad_relations'::text[])
ORDER BY c.relname,i.relname;

-- FK implementation triggers are represented by the constraint definitions.
SELECT c.relname AS table_name,t.tgname,t.tgenabled,pg_get_triggerdef(t.oid,true) AS trigger_definition
FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relname=ANY(:'sedad_relations'::text[]) AND NOT t.tgisinternal
ORDER BY c.relname,t.tgname;

ROLLBACK;
\echo 'Read-only inspection finished. No reconciliation, migration or storage activation was performed.'
