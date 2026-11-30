-- Private test prerequisites ONLY, copied from the source-defined grant shape.
-- Not a migration. No automatic real users, role approvals or operational data.
CREATE TABLE IF NOT EXISTS scoped_access_grants (
 environment text NOT NULL CHECK(environment IN ('development','production')),
 issuer text NOT NULL, clerk_subject text NOT NULL,
 user_id text NOT NULL REFERENCES users(id), pool_scope text NOT NULL CHECK(pool_scope='sedad-existing-pool'),
 approval_reference text NOT NULL, approved_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz,
 PRIMARY KEY(environment,issuer,clerk_subject),
 UNIQUE(environment,issuer,user_id)
);
CREATE TABLE IF NOT EXISTS user_access_grants (
 clerk_subject text PRIMARY KEY, user_id text NOT NULL UNIQUE REFERENCES users(id),
 pool_scope text NOT NULL CHECK(pool_scope='sedad-existing-pool'),
 approved_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz
);
GRANT SELECT ON scoped_access_grants,user_access_grants TO sedad_motor_writer;
