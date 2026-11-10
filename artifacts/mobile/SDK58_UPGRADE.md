# SDK 58 upgrade

## Result

Upgraded the actual framework and native modules using Expo's no-argument
`expo install --fix`, not a manifest SDK-number substitution.

| Package | Resolved version |
| --- | --- |
| Expo | 58.0.23 |
| Expo Router | 58.0.30 |
| React / React DOM / matching test renderer | 19.3.0 |
| React Native | 0.88.1 |
| Reanimated / Worklets | 4.7.1 / 0.13.0 |
| React Native Testing Library | 14.1.0 |
| create-launch | 0.4.1 |

Official references:
- https://docs.expo.dev/workflow/upgrading-expo-sdk-walkthrough/
- https://expo.dev/changelog/sdk-58
- https://docs.expo.dev/router/migrate/sdk-57-to-58/

## Compatibility changes

- Shared API-client development React now matches the mobile runtime. Previously
  React Query resolved a different React instance and triggered invalid-hook
  errors. A focused regression test checks actual module identity, not only
  version numbers.
- Root/workspace React declaration packages match the SDK's 19.3.0 types, so
  third-party declarations resolve consistently under pnpm. A root frozen
  install relinks all workspaces, not just the filtered package.
- Custom bottom navigation uses SDK 58 Router's `useRouter().navigate` with
  explicitly typed existing routes. Colors, tab layout, insets and labels stay
  unchanged.
- Removed the no-longer-supported React Native `StatusBar.backgroundColor`
  prop. The viewer's existing background remains unchanged.
- The legacy splash config moves into the splash plugin, retaining its existing
  image, contain mode and background color.
- Explicit SPA output and synchronous web routes preserve the current web
  architecture instead of adopting SDK 58's new server-rendering default.
- Router tests import SDK 58's real fork parser/serializer. Native tests use
  Testing Library 14's asynchronous render/events/cleanup. Pending-request tests
  settle the held transport before awaiting event completion, preserving their
  disabled-state and failed-save assertions.
- The upstream Router no longer uses query-string's decoder chain. Removed its
  obsolete patch/override together; no incompatible decoder override, advisory
  suppression or skipped compatibility check was added.
- Landing-page installation label is SDK 58. The production HTTP verifier now
  checks both manifest SDK versions and the label against installed Expo.

## Verification

Passed:
- Workspace frozen-lockfile installation.
- `CI=1 pnpm exec expo install --check`.
- Online Expo Doctor: **20/20**.
- `pnpm run typecheck`: shared libraries, API, mobile, scripts and excluded
  design sandbox. A stale sandbox incremental cache was cleared; no compiler
  exclusions, weakened types or casts were introduced.
- Native suite: **64 tests**, including authentication/session lifecycle,
  signup errors, Settings failures, history timezone, offline monitoring and
  Router parsing.
- Mobile API/static-server/configuration/URL/React-resolution tests: **18**.
- Backend authentication, authorization, scoped grants, rate limits,
  Clerk-proxy bounds, device configuration and migration-unit tests: **30**.
- Device-scoping suite: **12** against its disposable isolated PostgreSQL
  cluster, never the application's database.
- Settings release prerequisites: **24**.
- Clean official `expo export --platform ios --clear` and Android equivalent,
  including Hermes bundles. No native projects or custom clients generated.
- Clean custom production build using an isolated production Metro process:
  **77 catalogued files**; iOS/Android manifests plus **75 unique referenced
  bundles/assets** served byte-for-byte at root and `/mobile/` routes.
  QR base path and SDK 58 label checked.
- Backend build.
- Restarted managed Expo workflow; its running iOS manifest advertises
  **58.0.0**.
- Web Preview screenshot reaches the existing styled Welcome home / sign-in
  screen without runtime errors. The development Clerk-key warning is expected
  in development and is not evidence of production configuration.
- Dependency audit: **0 Critical, 0 High**, five open Moderate tooling findings;
  see the current section in `SECURITY_REVIEW.md`.

Logs and disposable exports: `generated-artifacts/sdk58/` (not committed or
published). These exports and production artifacts are validation output,
not deployment approval.

## Explicit limits

- No republishing, visibility changes, owner grants, database migration, live
  readings or operational database writes were performed.
- Production-build validation uses a synthetic non-secret Clerk publishable
  fixture. It validates packaging/configuration guards, not live production
  sign-in. A future authorized publication must rebuild using Replit-managed
  production Clerk injection; never upload these fixture build files manually.
- At the original upgrade verification the published iOS manifest reported
  **57.0.0**. A subsequent read-only authentication investigation confirms the
  live deployment now serves **58.0.0**, but lacks CLI account metadata.
  See `EXPO_GO_AUTHENTICATION.md` for the separate self-hosted manifest issue,
  authenticated local rebuild and publishing-environment blocker.
- Physical Expo Go 58 execution is not established by exports or web Preview.
  Device acceptance must report the actual device/platform and result. Use
  the restarted development preview QR, not the unchanged published QR.
- The full Settings browser release suite was not rerun because it creates
  database fixtures. Its earlier failed prerequisite occurred while the Expo
  workflow was intentionally stopped for the upgrade. Focused native Settings
  tests and prerequisite tests pass without touching saved records.

## Device acceptance

Device acceptance was offered for iPhone / iOS / stock Expo Go SDK 58.
The user chose **Skip device verification**; no physical-device pass is claimed.
On stock Expo Go 58,
test the development preview: sign-in/sign-out, tabs, headers/back navigation,
keyboard/forms, camera-image zoom and animations. Do not trigger emergency or
edit saved pool records solely for this check. Record any access-gate or
Clerk error exactly; never change visibility or bypass authentication.
