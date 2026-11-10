# Production Expo manifest repair

## Observed production failure

Read-only inspection of the successful public deployment at
`https://sedad-pool-monitor.replit.app/mobile/` reproduced:

```http
GET /mobile/
expo-platform: ios
expo-protocol-version: 1

HTTP 404
{"error":"Manifest not found for platform: ios"}
```

The production investigation also found 404s for the direct iOS/Android
manifests and generated bundle paths. The landing page returned 200 and its QR
target was correctly `exps://sedad-pool-monitor.replit.app/mobile`.
The deployment build logs recorded successful manifests, bundles and 53 copied
asset registrations before the server started.

### Packaging problem

`.replitignore` explicitly excluded `/artifacts/mobile/static-build/`, the
exact runtime output directory. That exclusion is removed; the separate Git
exclusion remains. The logs do not expose the final container's file listing
or ignore-rule evaluation. Missing entries in the runtime catalogue are
confirmed; exclusion during packaging is strongly supported by configuration,
not directly proven by an image inspection.

### Independently reproduced asset-path problem

The old local build indexed only five public files despite reporting 53 copied
asset registrations. Bundle asset locations retained source paths containing
`../../node_modules/.pnpm`, which the hardened catalogue correctly refused to
expose. The old copy operation also ignored image-scale and platform variants.

Dependency assets now get deterministic hashed public directories with their
original public filenames. Asset hashes distinguish different iOS/Android
content; all registered scales are copied, preferring platform-specific source
files. This changes serving locations, not image/font content or UI styling.
Hidden entries, symlinks, traversal and request-derived filesystem paths are
still forbidden.

## Changes

- `.replitignore`: include required production output; keep design sandbox and
  generated reports/backups excluded.
- `server/build-files.cjs`: shared secure catalogue, safe public asset paths,
  platform/scale filename resolution and complete output validation.
- `server/serve.js`: use the catalogue and fail before listening if either
  manifest, a bundle, a manifest asset or a registered bundle asset is missing.
  Log the verified catalogue count without exposing secrets or adding a
  diagnostic HTTP route.
- `scripts/build.js`: copy public assets safely, retain platform/scale variants,
  rewrite bundle URLs and Expo host metadata consistently with `/mobile`, and
  validate the final output before declaring success.
- `scripts/verify-production-output.cjs`: temporary local production-server
  verification using iOS/Android Expo headers and byte-for-byte asset checks.
- `tests/api/static-server-security.test.cjs`: regression coverage for
  negotiation routes, packaging rules, missing output, asset paths, scales and
  existing security restrictions.

## Verification

Run the existing production build with the real production environment through
the normal publishing configuration. Do not copy development keys into it.
To check an already-generated build locally without contacting production:

```bash
BASE_PATH=/mobile/ pnpm --filter @workspace/mobile exec node \
  scripts/verify-production-output.cjs https://sedad-pool-monitor.replit.app
```

This starts and stops a temporary local server. It checks iOS and Android
manifest responses at `/`, `/mobile/` and `/mobile/manifest`; protocol headers;
base-path metadata; the QR base path; and every unique manifest/bundle asset,
including image-scale variants. Responses must match the indexed bytes.

The repair was checked with a clean local production-mode build using the real
public hostname and a synthetic live-format **public** Clerk key. It did not
contact production Clerk or test a real production sign-in. Authentication and
record authorization code/settings were not changed.

Results: **77 catalogued files**, with **75 unique bundle/asset URLs** fetched
successfully and matched byte-for-byte. Both platform manifests and all tested
root/base-path negotiation routes returned 200 with the Expo protocol header.
All **31** focused server, production-configuration, authorization, device-auth
and proxy-bound tests passed. Mobile typechecking also passed.

## Applying the prepared repair

**Republishing is required. No republish was performed.** The existing live
revision remains unchanged. Use the existing build/run commands, host,
production Clerk settings and visibility; no database migration or new access
grant is part of this repair.

After an explicitly authorized republish, confirm the startup log contains
`Verified Expo production catalogue`, then perform a read-only live check:

```bash
curl --fail --silent --show-error \
  -H 'expo-platform: ios' \
  -H 'expo-protocol-version: 1' \
  -H 'Accept: application/expo+json,application/json' \
  https://sedad-pool-monitor.replit.app/mobile/
```

Expect 200 and an iOS manifest, then check its `launchAsset.url` and referenced
assets and scan the QR in Expo Go on iPhone. Local serving verification is not
physical-device verification or proof that an unpublished revision is live.
If the next image still omits files, startup now fails explicitly instead of
advertising a healthy QR landing page; use that catalogue error to investigate
the deployment image collection stage.

No production database queries, writes, migrations, access grants, device
uploads or visibility changes were performed.
