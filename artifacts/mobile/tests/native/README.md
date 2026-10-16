# Native Settings feedback tests

```sh
pnpm --filter @workspace/mobile run test:settings:native
pnpm --filter @workspace/mobile run typecheck
```

No preview server, API, database, credentials, phone, simulator, or hardware is
required. This suite is separate from `test:settings` (the live web/browser
CRUD/reload suite) and the backend audit-integrity tests.

## What runs

Jest uses the Expo native preset, React Native Testing Library, and a
React Test Renderer version matching React. The same assertions run with
`Platform.OS` set to **ios** and **android**:

- `showSaveError` calls native `Alert.alert` with the supplied message.
- Failed generated-client member/contact POST, PATCH, and DELETE calls invoke
  native Alert feedback, retain entered fields or saved records, and do not
  change the confirmed query cache.
- Save and delete controls expose a disabled accessibility state during pending
  requests, then become usable after failure.
- Manual Raise/Lower requests disable both controls while pending. Failed saves
  restore both the displayed status and last confirmed device cache.
- Failed automatic device PATCH requests restore confirmed device state.
  The existing emergency partial-failure warning is asserted separately from
  Settings' native Alert feedback.

`SettingsScreen`, `SettingsActionModal`, `AppDataProvider`, generated API hooks,
and React Query execute their real code. Only the generated client's transport
and native capabilities are mocked: storage, safe-area container, keyboard
scroll container, icons, navigation, clipboard, audio, and haptics. Unexpected
transport requests fail instead of reaching the network. The emergency test
uses a synthetic alert and disables alarm notifications.

Each render gets its own QueryClient; renderers are unmounted and caches cleared
after every test. Infinite test-only query/mutation garbage-collection times
avoid background cache timers keeping Jest alive. Asynchronous UI recovery is
awaited independently of the Alert callback.

These tests verify component behavior for both platform branches, **not actual
iPhone/Android system dialog appearance, keyboard layout, audio, or device
integration**. Native keyboard and large-text usability still need dedicated
coverage. Jest's cache is kept under the ignored `generated-artifacts/` directory.
