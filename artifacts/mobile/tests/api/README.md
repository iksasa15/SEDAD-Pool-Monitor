# Preview API connection checks

Run `node --test artifacts/mobile/tests/api/preview-api-proxy.test.cjs` from the
workspace root. These tests use isolated temporary HTTP servers, not the app
database. They verify POST body/status forwarding, non-API fallthrough, OPTIONS
CORS headers, validation errors, and an explicit 502 when the upstream is down.

Development web builds use relative `/api` URLs. Metro's development middleware
relays those requests to the existing API Server workflow on loopback port 8080.
This avoids a separate browser-to-API origin and its preflight/third-party-host
dependency. It does not replace the database, accept writes locally, or retry
POSTs. If the API workflow is unavailable, the relay returns an error.

Native and production bundles retain their existing public API URL. The relay is
not a production static-server feature. If the managed API service port changes,
update and verify the development relay target alongside that configuration.

The browser regression `tests/settings/member-connection.spec.ts` blocks the old
cross-origin API host, saves through the real form, reloads, and reads the saved
record from the same preview origin. Run it with the existing evidence launcher:
`pnpm --filter @workspace/mobile run test:settings --grep 'member connection:'`.
Its fixture cleans up only the exact test-owned email; it never resets lists or
deletes existing members.
