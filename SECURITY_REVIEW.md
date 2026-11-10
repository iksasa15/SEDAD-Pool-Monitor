# SEDAD dependency and production-security review

Reviewed 2026-11-10. No publishing, visibility changes, hardware uploads, database
migrations, operational writes, identity grants or advisory dismissals performed.

## Results

| Scanner | Before | After |
| --- | --- | --- |
| Dependencies | 39: 1 Critical, 16 High, 15 Moderate, 7 Low | 7: 0 Critical, 3 High, 4 Moderate, 0 Low |
| Static code | 2 High file-serving findings | 0 findings; scan complete |
| Privacy/dataflow | 0 findings | 0 findings |

All 39 dependency findings are accounted for below. The two code findings are
additional to those 39. Seven advisories remain **open**, not dismissed.
Raw before/after scanner results and verification logs are retained under the
Git/deployment-excluded `generated-artifacts/security-review/` directory.

## Compatible fixes applied: 32 dependency findings

| Package | Findings resolved | Installed fixed version | Production relevance |
| --- | ---: | --- | --- |
| proxy-addr | 1 Critical | 2.0.8 through Express 5.3.0 | API dependency; the specific spoofing exploit needs affected trust-subnet configuration. Fixed rather than relying on configuration alone. |
| body-parser | 1 High | 2.4.0 | API request parsing; compressed-body trailing bytes could crash the process before route authorization. |
| brace-expansion | 3 | 5.0.12 | Expo/code-generation glob tooling. Older 1.x used by Jest remains outside these reported affected ranges. |
| fast-uri | 5 | 3.1.9 | OpenAPI/code-generation tooling. |
| markdown-it | 3 | 14.3.3 | Orval/TypeDoc tooling, not an app Markdown renderer. |
| node-forge | 12 | 1.4.3 | Expo certificate/signing tooling; build-chain risk, not this API's Clerk/TLS implementation. |
| qs | 1 | 6.16.1 | Express parsing dependency. |
| source-map-js | 1 | 1.2.2 | Bundling/PostCSS tooling. |
| vite | 5 | 7.3.8 | Design sandbox development server; sandbox excluded from publishing. |

Tried direct-parent and in-range transitive refreshes first. Compatible security
floors in `pnpm-workspace.yaml` were necessary where parent resolution retained
older vulnerable dependencies. No package firewall or minimum-release-age
protections were bypassed. React type packages are aligned to 19.2.18/19.2.7 to
avoid mixing incompatible nominal ref types across SDK 57 and the sandbox.
The Expo SDK, React Native version, UI components/styles and auth rules were
not changed.

## Production file-serving findings

Both High findings pointed to `artifacts/mobile/server/serve.js`: manifest and
static file reads derived from request paths. Replaced dynamic request-path
filesystem access with a startup catalogue of trusted build files and exact
platform-manifest lookups. Dotfiles and symlinks are excluded. Readers use
`O_NOFOLLOW` to reject a file replaced by a symlink after startup. Invalid URL
encoding and missing/replaced assets return errors without crashing the server.
Landing-page rendering and native manifests/bundles retain their interface.

Regression tests cover normal assets, both manifests, encoded traversal,
lookalike prefixes, hidden files, initial/replacement symlinks, malformed
encoding and continued availability after rejected requests. No scanner
suppression was introduced.

## Seven remaining open findings

| Severity / advisory | Dependency path and production impact | Why not forcibly changed |
| --- | --- | --- |
| High — GHSA-qr28-fpjm-wq7f | Expo Router → query-string 7.1.3 → decode-uri-component 0.2.2. **Mobile runtime concern:** malformed deep-link/query strings may cause CPU denial of service. Not an Express decoder. | Fixed 0.5.1 is ESM; the current query-string importer uses CommonJS `require()` and calls its result directly. A forced 0.x override can break routing. Needs an upstream-supported or separately validated compatible replacement. |
| Moderate — GHSA-vcc3-ghjq-m6fr | Same mobile decoder path; malformed percent-encoding denial of service. **Production mobile concern.** | Same module-format compatibility issue; addressed together with the High decoder advisory. |
| High — GHSA-mrhx-c7xc-m3w5 | zod 3.25.76, present in the API build and shared validation. **Production dependency.** Reported vector is excessive validation issues from attacker-controlled arrays. Inspected request schemas are object-shaped; array schemas are response validation over database data. Express also retains its default bounded JSON body size. This reduces the identified exposure but does not resolve the advisory. | Scanner's fix is 4.6.6+. Current generated contracts explicitly target Zod 3, and the workspace also uses `zod/v4`. Requires a deliberate contract/generator/Drizzle compatibility migration, not a blind major override. Kept High/open. |
| High — GHSA-w5hq-g745-h8pq | Expo config plugins → xcode 3.0.1 → uuid 7.0.3. **Build/tooling dependency, not an API or shipped native app runtime dependency.** Current xcode caller uses `uuid.v4()`; the advisory concerns buffered v3/v5/v6 calls. | Fixed uuid 11.1.1 is a major change. Latest xcode is also a major change outside the Expo parent's declared 3.x range. Needs an upstream-compatible tooling update. |
| Moderate — GHSA-3g3m-2fjr-6pw4 | Expo config/config plugins → glob 13.0.6. **Build/tooling only** in this project; no public API accepts glob patterns or invokes it. | Fix requires glob 14.0.2+, outside the parent's current major range. |
| Moderate — GHSA-g3hv-75wg-m249 | Same Expo glob path → minimatch 10.2.6. **Build/tooling only**; no application route exposes pattern evaluation. | Fix requires minimatch 11.0.1+, outside the parent's current major range. |
| Moderate — GHSA-gcqx-w48m-w2h4 | Expo config and Jest → deepmerge 4.3.1. **Build/test tooling**, merging project-controlled configuration; no API route merges request data with this package. | Scanner reports no patched version. Retained as an open build-chain risk; do not treat absence of a runtime path as a global dismissal. |

Advisory details:
`https://github.com/advisories/<GHSA-ID>` using the IDs above.
Future code must not expose build tooling to untrusted files/configuration or
introduce unconstrained request arrays while these findings remain open.
This is **not an all-clear security result**.

## Verification

- Frozen-lockfile installation succeeded.
- Full workspace TypeScript checks passed, including API, mobile and sandbox.
- 33 focused security/authentication/configuration/static-server tests passed.
- 12 isolated PostgreSQL/device-scoping/access-grant tests passed. They create
  their own temporary cluster, never write to the operational database, and
  verify unrelated devices, mismatched identities, issuer/environment isolation,
  revocations, production seed prevention and association behavior.
- 62 native tests across seven suites passed, including authentication form
  lifecycle, session cache isolation and settings interactions.
- Clean API build and fresh isolated-Metro iOS/Android production JS bundles,
  manifests and 53 assets built successfully. Used a synthetic public example
  hostname and synthetic live-format **publishable** configuration, not an
  actual production tenant or deployment. Real production login remains a
  future production-environment check.
- Restarted existing API, Expo and sandbox workflows successfully. Mobile
  preview renders the existing login screen without a runtime exception.
- Optional desktop React Native DevTools reports a missing Linux shared
  library; it did not prevent preview, Metro or either production bundle.
- Existing `settings-release` workflow has an earlier failed run because Expo
  preview was unavailable at its preflight. Did not rerun the browser mutation
  suite: that creates operational fixtures, prohibited by this request. Its
  failed historical run is not claimed as passing; native settings tests passed.
- Read-only inventories before and after: all row counts and sorted-row content
  hashes match across all 12 application tables, including Owner/profile data,
  legacy/scoped grants and explicit Pi/Camera/Safety Net associations.
- Dependency, static and privacy scanners rerun successfully. A full tracked
  Security Center scan also completed.

No live user sign-in session was created, no production Owner was approved, and
no operational record was added, updated or deleted.
