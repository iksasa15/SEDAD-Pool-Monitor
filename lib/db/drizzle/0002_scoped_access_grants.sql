-- Additive development patch only. Publish manages production schema.
-- No grant backfill, reassignment, revocation or operational data changes.
CREATE TABLE scoped_access_grants (
  environment text NOT NULL CHECK (environment IN ('development','production')),
  issuer text NOT NULL,
  clerk_subject text NOT NULL,
  user_id text NOT NULL REFERENCES users(id),
  pool_scope text NOT NULL CHECK (pool_scope = 'sedad-existing-pool'),
  approval_reference text NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  PRIMARY KEY (environment, issuer, clerk_subject),
  CONSTRAINT scoped_access_grants_environment_issuer_user_unique UNIQUE (environment, issuer, user_id)
);
