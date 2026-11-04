# Database schema history

`0001_pi_device_associations.sql` is an additive, explicitly applied development
patch for confirmed Pi-to-Camera/Safety Net links. It creates an empty table only:
no devices or owner grants are changed and no associations are auto-backfilled.
It is not a replacement baseline or a complete replayable migration chain
(the historical baseline predates other current tables). The TypeScript schema
is authoritative for the managed publish diff. Do not run this patch at startup,
in a build hook, or against managed production; no publication is authorized.

`0000_records_baseline.sql` is the initial snapshot of the existing alerts table
and the persistent household/device tables. Generate subsequent migrations with:

```sh
pnpm --filter @workspace/db run generate
```

The baseline can create a fresh database; do not run it against an already
populated database (it contains `CREATE TABLE`, not a data import). Existing
development databases continue to use `pnpm --filter @workspace/db run push`,
which compares the Drizzle schema with the database without replacing records.
Managed production schema changes are applied by Replit's publish flow, not by
application startup or deployment build hooks.

## Restart regression check

Use a development database and a running API workflow. Do not edit records from
another session while this check runs: it temporarily changes the first user's
name/preferences and device fields, then restores their original values.

```sh
pnpm --filter @workspace/db run test:persistence -- migrations
pnpm --filter @workspace/db run test:persistence -- prepare
# Restart the existing API Server workflow.
pnpm --filter @workspace/db run test:persistence -- verify
pnpm --filter @workspace/db run test:persistence -- cleanup
```

`prepare` writes a recovery snapshot to the Git-ignored `tmp/` directory before
changing existing records. `verify` checks complete API responses, including
IDs and timestamps, after an actual process restart. It covers users,
notification preferences, created/updated family members and emergency
contacts, devices, sensor readings, and deleted records. `cleanup` removes only
test-created rows and restores the changed fields. Run cleanup even if a check
fails; keep the snapshot until cleanup succeeds.

The `migrations` check applies the baseline in a temporary PostgreSQL schema
inside a rolled-back transaction, checking table creation and foreign keys
without altering existing tables. Requests use the shared proxy at
`http://localhost:80/api`.
