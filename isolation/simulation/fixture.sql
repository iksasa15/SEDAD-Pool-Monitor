-- Test-owned infrastructure only. NOT an operational migration or domain schema.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON DATABASE sedad_integration_disposable FROM PUBLIC;
CREATE ROLE sedad_isolation_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE TABLE public.isolation_identities (
  id text PRIMARY KEY CHECK (id IN ('synthetic-owner', 'synthetic-member')),
  role text NOT NULL CHECK (role IN ('synthetic-owner', 'synthetic-member')),
  namespace text NOT NULL CHECK (namespace = 'SIMULATION_ONLY'),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  revoked boolean NOT NULL DEFAULT false
);
CREATE TABLE public.isolation_probes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id text NOT NULL REFERENCES public.isolation_identities(id),
  marker text NOT NULL CHECK (marker = 'synthetic-probe')
);
GRANT CONNECT ON DATABASE sedad_integration_disposable TO sedad_isolation_runtime;
GRANT USAGE ON SCHEMA public TO sedad_isolation_runtime;
GRANT SELECT ON public.isolation_identities TO sedad_isolation_runtime;
GRANT SELECT, INSERT ON public.isolation_probes TO sedad_isolation_runtime;
GRANT USAGE, SELECT ON SEQUENCE public.isolation_probes_id_seq TO sedad_isolation_runtime;
