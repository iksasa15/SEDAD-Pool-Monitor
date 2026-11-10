# SEDAD dependency and production-security review

## Current SDK 58 audit — 2026-11-10

The SDK 58 upgrade supersedes the SDK 57 dependency details below. Current
dependency audit: **0 Critical, 0 High, 5 Moderate, 0 Low**. No advisories have
been suppressed or dismissed.

- Expo 58.0.23 / Router 58.0.30 remove the `query-string` /
  `decode-uri-component` chain entirely. The now-unused parent patch and its
  scoped override were removed together, rather than retaining a vulnerable
  parent or overriding an incompatible import. Tests exercise Router's actual
  SDK 58 fork parser/serializer and malformed query handling.
- Zod 4 and the existing API security fixes remain in place.
- React types are now consistently 19.3.0. Shared-client React resolves to the
  same 19.3.0 instance as the mobile application, React Query and React Native.
- Remaining **open tooling findings**: deepmerge 4.3.1
  (GHSA-gcqx-w48m-w2h4); glob 10.5.0 and 13.0.6
  (GHSA-3g3m-2fjr-6pw4); minimatch 9.0.9 and 10.2.6
  (GHSA-g3hv-75wg-m249). Paths include Expo CLI/fingerprint, Jest and
  Orval/TypeDoc. The API routes do not expose glob patterns, filesystem walks,
  or deepmerge of request objects. These are retained build-chain risks, not
  a claim that the advisories are harmless. Suggested glob/minimatch fixes
  require major upgrades outside the SDK's selected matrix; none were forced.

Validation details and limits: `artifacts/mobile/SDK58_UPGRADE.md`.

## Historical SDK 57 remediation record

Reviewed 2026-11-10. No publishing, visibility changes, hardware uploads, database
migrations, operational writes, identity grants or advisory dismissals performed.

## Results

| Scanner | Before | After |
| --- | --- | --- |
| Dependencies | 39: 1 Critical, 16 High, 15 Moderate, 7 Low | 3: 0 Critical, 0 High, 3 Moderate, 0 Low |
| Static code | 2 High file-serving findings | 0 findings; scan complete |
| Privacy/dataflow | 0 findings | 0 findings |

All 39 dependency findings are accounted for below. The two code findings are
additional to those 39. Three Moderate advisories remain **open**, not dismissed.
Raw before/after scanner results and verification logs are retained under the
Git/deployment-excluded `generated-artifacts/security-review/` directory.

## Compatible fixes applied: 36 dependency findings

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
| decode-uri-component | 2 | 0.5.1 | Router's synchronous CommonJS caller is patched to unwrap the new ESM default export; verified under Node, native Jest transformation and clean Metro production builds. |
| zod | 1 | 4.6.7 | Generated contracts migrated to Zod 4. Old Zod 3 is also removed from build tooling by an upstream-compatible SDK 57 patch update. |
| uuid | 1 | Vulnerable 7.x copy removed | SDK 57 patch-level tooling refresh removes the old Xcode dependency path; no forced UUID major override. |

Tried direct-parent and in-range transitive refreshes first. Compatible security
floors in `pnpm-workspace.yaml` were necessary where parent resolution retained
older vulnerable dependencies. No package firewall or minimum-release-age
protections were bypassed. React type packages are aligned to 19.2.18/19.2.7 to
avoid mixing incompatible nominal ref types across SDK 57 and the sandbox.
The SDK remains **57** (Expo 57.0.32, Router 57.0.30, CLI 57.0.33) with its
officially aligned patch versions; React Native, UI components/styles and auth
rules are unchanged. `expo-asset` is now an explicit compatible peer dependency
for the existing audio feature.

### Targeted URL-decoder compatibility migration

The latest SDK-57 Router still requires query-string 7.1.3. Instead of blindly
overriding a callable CommonJS dependency with an ESM namespace, the committed
`patches/query-string@7.1.3.patch` adapts the parent import to `.default`.
A parent-scoped decoder version and pnpm's verified patch hash install together.
No decoder implementation is copied or forked; the patched upstream algorithm
is used. Query-string's public synchronous API is unchanged. Node 24 is the
configured project runtime; Metro transforms the ESM decoder for native builds.

Tests exercise the actual Router dependency's parse/stringify/parseUrl APIs,
encoded auth return state, plus signs, Unicode/Arabic, repeated keys, malformed
percent sequences and a bounded child-process adversarial-input check. Native
tests exercise the real Router parsing/serialization modules, not mocked Router
functions. The ESM decoder is explicitly transformed in native Jest.

Resolved advisories: **GHSA-qr28-fpjm-wq7f**, **GHSA-vcc3-ghjq-m6fr**.

### Tested Zod 4 migration

The catalog installs Zod 4.6.7, Orval explicitly generates version-4 contracts,
and zod-validation-error is updated to its compatible major. Generated HTTP
contracts were regenerated without changing the API specification or schema.
A synthetic Zod-3 baseline checks every exported schema against valid/invalid
inputs, output stripping, nullable fields, enums and date/string coercion.
The only allowed behavior difference is intentional rejection of missing
required path IDs, which Zod 3 coerced into the string `"undefined"`.
Valid path IDs and authentication authorization behavior remain unchanged.
The patched runtime's early-abort option is separately tested against a large
invalid collection; this test does not claim all default parses abort early.

The compatible upstream Expo patch/CLI update also removes Zod 3 entirely from
the lockfile. The API source map confirms Zod 4.6.7 and no Zod 3.
Resolved advisory: **GHSA-mrhx-c7xc-m3w5**. The SDK tooling refresh additionally
resolves **GHSA-w5hq-g745-h8pq** by removing UUID 7.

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

## Three remaining open findings — build/test tooling

| Severity / advisory | Dependency path and production impact | Why not forcibly changed |
| --- | --- | --- |
| Moderate — GHSA-3g3m-2fjr-6pw4 | Expo → @expo/fingerprint 0.20.15 → glob 13.0.6. **Build/tooling only** in this project; no public API accepts glob patterns or invokes it. Other updated Expo tooling now uses glob 14. | Remaining fingerprint parent still requires glob 13; fix requires a parent-supported glob 14.0.2+ update. |
| Moderate — GHSA-g3hv-75wg-m249 | Same fingerprint glob path → minimatch 10.2.6. **Build/tooling only**; no application route exposes pattern evaluation. | Fix requires a parent-supported minimatch 11.0.1+ update. |
| Moderate — GHSA-gcqx-w48m-w2h4 | Expo config and Jest → deepmerge 4.3.1. **Build/test tooling**, merging project-controlled configuration; no API route merges request data with this package. | Scanner reports no patched version. Retained as an open build-chain risk; do not treat absence of a runtime path as a global dismissal. |

Advisory details:
`https://github.com/advisories/<GHSA-ID>` using the IDs above.
Future code must not expose build tooling to untrusted files/configuration.
This is **not an all-clear security result**.

## Verification

- Frozen-lockfile installation succeeded.
- Full workspace TypeScript checks passed, including API, mobile and sandbox.
- 40 focused security/authentication/configuration/static-server/contract/decoder tests passed.
- 12 isolated PostgreSQL/device-scoping/access-grant tests passed. They create
  their own temporary cluster, never write to the operational database, and
  verify unrelated devices, mismatched identities, issuer/environment isolation,
  revocations, production seed prevention and association behavior.
- 64 native tests across eight suites passed, including actual Router decoding,
  authentication form lifecycle, session cache isolation and settings interactions.
- Clean API build and fresh isolated-Metro iOS/Android production JS bundles,
  manifests and 53 assets built successfully. Used a synthetic public example
  hostname and synthetic live-format **publishable** configuration, not an
  actual production tenant or deployment. Real production login remains a
  future production-environment check.
- Restarted existing API, Expo and sandbox workflows successfully. Mobile
  preview renders the existing login screen without a runtime exception.
- Optional desktop React Native DevTools reports a missing Linux shared
  library; it did not prevent preview, Metro or either production bundle.
- Expo's SDK dependency-alignment check passes. An initial Expo Doctor check
  identified legacy `expo.splash` config and a missing direct audio asset peer.
  The peer is fixed. Legacy splash settings are deliberately retained rather
  than changing visual configuration in a security fix. A later Doctor run
  timed out and is not claimed as passed; this is separate from the successful
  typechecks, builds and security scans.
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
