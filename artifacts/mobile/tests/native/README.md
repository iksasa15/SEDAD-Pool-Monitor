# Native Settings feedback and Home demo-warning tests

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

## Home demo-data warnings

`pool-data-notice.test.tsx` mounts the real shared provider and `PoolDataNotice`
without loading Settings or mocking the generated hooks. Both iOS and Android
platform branches verify:

- No warning during initial loading or for valid API readings.
- HTTP 503/network failure versus null/empty-204 or incomplete sensor data.
- Explicit unverified-safety copy for demo pool readings, and a device-only
  disclosure when only Safety Net status comes from fallback.
- One grouped accessible label containing the title and disclosure, plus the
  configured polite live-region prop.
- Font scaling is not disabled/capped, text is not restricted to a fixed line
  count/height, and rendered strings remain inside native Text containers.
- Source/reason transitions update visible and accessible labels; API recovery
  removes the warning; failed refreshes preserve cached API data without
  incorrectly labeling it demo.

All transport calls are asserted GET-only. Test-local fake timers advance the
provider's real retry policy; no production retry setting is weakened. Cleanup
unmounts the renderer, clears its isolated client, then clears/restores timers.
Settings tests keep their existing behavior and assertions.

The shared freshness hook is also exercised with real query-cache events:
successful fetch metadata establishes pool/device receipt times independently;
failures retain those times and display saved-reading warnings without demo
labels. A manual cache edit cannot advance a receipt or clear the failed-refresh
state. Pool-only/device-only warning cases verify independent recovery on both
platform branches. No monitoring values or production persistence rules change.

`pool-offline.test.tsx` additionally sets React Query's `onlineManager` offline on
both platform branches, verifies that refresh is paused before transport calls
start, then holds the resumed responses. Reconnection alone does not clear the
notice or advance the last usable receipt; a usable response does. A resumed null
response retains the wait-for-data notice and receipt without changing the
existing no-data fallback/retention policy. Each test restores its prior online
state after unmounting/clearing the client and restores test timers.

### Native connectivity limitation

These tests simulate `onlineManager` state. They **do not** prove that iOS or
Android automatically reports airplane mode or connectivity changes to the app.
The current root uses React Query's default browser online/offline event wiring;
no native network-state listener is configured. Native transport errors still
produce the existing failed-refresh warning, but automatic native paused/offline
detection needs a separate platform connectivity bridge and device validation.
No new native connectivity capability or permission is claimed by these checks.

### What these accessibility checks do not prove

React Native's `accessibilityLiveRegion` is an **Android** API. Keeping a polite
prop on an iOS-rendered component does not implement or prove an automatic
VoiceOver announcement; this component currently makes no explicit iOS
`AccessibilityInfo.announceForAccessibility` call. Its grouped label is available
for navigation, but automatic spoken source changes on iPhone are not certified.

These Jest checks inspect native component props and rendered trees, not actual
TalkBack/VoiceOver speech, reading order on a phone, native text layout at large
system font sizes, clipping, or simulator/device screenshots. Real-device
screen-reader and visual checks remain necessary for those claims. The existing
Settings keyboard/large-text work is separate from this Home notice coverage.

Each render gets its own QueryClient; renderers are unmounted and caches cleared
after every test. Infinite test-only query/mutation garbage-collection times
avoid background cache timers keeping Jest alive. Asynchronous UI recovery is
awaited independently of the Alert callback.

These tests verify component behavior for both platform branches, **not actual
iPhone/Android system dialog appearance, keyboard layout, audio, or device
integration**. Native keyboard and large-text usability still need dedicated
coverage. Jest's cache is kept under the ignored `generated-artifacts/` directory.
