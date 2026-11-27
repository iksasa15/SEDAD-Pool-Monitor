-- PRIVATE DISPOSABLE CLUSTER ONLY. Bootstrap sets up roles; none are operational.
CREATE ROLE sedad_alarm_migration_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
CREATE ROLE sedad_alarm_runtime_reader LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
CREATE ROLE sedad_alarm_runtime_writer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
REVOKE ALL ON DATABASE postgres FROM PUBLIC;
GRANT CONNECT ON DATABASE postgres TO sedad_alarm_migration_owner, sedad_alarm_runtime_reader, sedad_alarm_runtime_writer;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO sedad_alarm_migration_owner;
GRANT USAGE ON SCHEMA public TO sedad_alarm_runtime_reader, sedad_alarm_runtime_writer;
-- Revoke the GLOBAL built-in default: a per-schema REVOKE cannot remove a
-- global default grant. This is scoped to this disposable fixture's owner role.
ALTER DEFAULT PRIVILEGES FOR ROLE sedad_alarm_migration_owner
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
