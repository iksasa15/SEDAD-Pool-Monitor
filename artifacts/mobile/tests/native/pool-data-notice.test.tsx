import { Platform, StyleSheet } from 'react-native';
import { act, cleanup, waitFor } from '@testing-library/react-native';
import type { PoolStatus } from '@workspace/api-client-react';
import { getGetPoolDevicesQueryKey, getGetPoolStatusQueryKey } from '@workspace/api-client-react';
import { formatApiReceipt } from '@/utils/formatApiReceipt';
import { mockPoolStatus } from '@/data/mock-data';
import { installTransport, mountPoolNotice, net } from './harness';

const noSafetyVerification = 'Sample values. Pool safety is not verified.';
const unavailableTitle = 'Demo readings · API unavailable';
const noDataTitle = 'Demo readings · No usable API data';
const deviceTitle = 'Safety Net demo · Device API unavailable';
const deviceDescription = 'Sample Safety Net status, not live device data.';
const apiPool: PoolStatus = {
  ...mockPoolStatus, status: 'Warning', riskScore: 29, message: 'Native API reading',
  sensorReading: {
    temperature: 31, salinity: 'High', depth: 1.8,
    cameraStatus: 'Offline', safetyNetStatus: 'Raised',
  },
};
const unavailable = () => Object.assign(new Error('Intentional native API outage'), { status: 503 });
type Mounted = Awaited<ReturnType<typeof mountPoolNotice>>;
type NativeTree = ReturnType<Mounted['toJSON']>;

function expectTextContainers(tree: NativeTree) {
  if (tree === null) return;
  if (Array.isArray(tree)) {
    for (const node of tree) expectTextContainers(node);
    return;
  }
  // Validate after asynchronous query updates, not just the initial render.
  for (const child of tree.children ?? []) {
    if (typeof child === 'string') expect(tree.type).toMatch(/Text$/);
    else expectTextContainers(child);
  }
}

function expectNotice(view: Mounted, title: string, description: string) {
  const group = view.getByTestId('pool-data-notice');
  expect(group.props.accessible).toBe(true);
  expect(group.props.accessibilityLiveRegion).toBe('polite');
  expect(view.getByLabelText(`${title}. ${description}`)).toBe(group);
  for (const content of [title, description]) {
    const text = view.getByText(content);
    // Undefined means the RN default (enabled/unlimited), not a size cap.
    expect(text.props.allowFontScaling).not.toBe(false);
    expect([undefined, 0]).toContain(text.props.maxFontSizeMultiplier);
    expect([undefined, 0]).toContain(text.props.numberOfLines);
    expect(StyleSheet.flatten(text.props.style)?.height).toBeUndefined();
  }
  expect(StyleSheet.flatten(group.props.style)?.height).toBeUndefined();
  expectTextContainers(view.toJSON());
}

function expectNoNotice(view: Mounted) {
  // Demo provenance is independent of saved-reading freshness warnings.
  expect(view.queryByTestId('pool-data-notice')).toBeNull();
  for (const title of [unavailableTitle, noDataTitle, deviceTitle])
    expect(view.queryByText(title)).toBeNull();
  expect(view.queryByText(noSafetyVerification)).toBeNull();
  expect(view.queryByText(deviceDescription)).toBeNull();
  expectTextContainers(view.toJSON());
}

const poolFaults = [
  { name: 'HTTP 503', response: () => { throw unavailable(); }, source: 'demo-unavailable', title: unavailableTitle },
  { name: 'network failure', response: () => { throw new TypeError('Native transport failed'); }, source: 'demo-unavailable', title: unavailableTitle },
  // customFetch represents both an empty 204 and a JSON null response as null.
  { name: 'null/empty data', response: () => null, source: 'demo-no-data', title: noDataTitle },
  { name: 'incomplete sensor reading', response: () => ({ ...apiPool, sensorReading: {} }), source: 'demo-no-data', title: noDataTitle },
] as const;

describe.each(['ios', 'android'] as const)('%s native pool data-source warning', (platform) => {
  let mounted: Mounted | undefined;
  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', platform);
    jest.useFakeTimers();
  });
  afterEach(async () => {
    await cleanup();
    mounted?.client.clear();
    mounted = undefined;
    // Unmount and clear query/mutation caches before dropping test timers.
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test('initial loading is not mislabeled demo, and valid API data has no warning', async () => {
    const api = installTransport();
    const pending = api.hold('GET', '/api/pool/status');
    mounted = await mountPoolNotice();
    const view = mounted;
    expect(view.current().poolDataSource).toBe('none');
    expectNoNotice(view);
    await act(async () => { pending.resolve(apiPool); });
    await waitFor(() => {
      expect(view.current().poolDataSource).toBe('api');
      expect(view.current().poolStatus).toEqual(apiPool);
      expectNoNotice(view);
    });
    expect(api.calls.every((call) => call.method === 'GET')).toBe(true);
  });

  test.each(poolFaults)('$name shows a safe, scalable grouped warning and clears it after recovery', async (fault) => {
    const api = installTransport();
    api.responses.set('GET /api/pool/devices', []);
    api.overrides.set('GET /api/pool/status', fault.response);
    mounted = await mountPoolNotice();
    const view = mounted;
    await waitFor(() => {
      expect(view.current().poolDataSource).toBe(fault.source);
      expect(view.current().poolStatus).toEqual(mockPoolStatus);
      expect(view.current().safetyNetDeviceStatus).toBe('Lowered');
      expect(view.current().safetyNetUsingMock).toBe(false);
      expectNotice(view, fault.title, noSafetyVerification);
    }, { timeout: 10_000 });

    // Transition an active unavailable warning to no-data without leaving its
    // old accessible label behind. Do not turn an empty list into demo devices.
    api.overrides.set('GET /api/pool/status', () => null);
    await act(async () => { await view.current().refreshPoolStatus(); });
    await waitFor(() => {
      expect(view.current().poolDataSource).toBe('demo-no-data');
      expect(view.current().poolDevices).toEqual([]);
      expect(view.queryByLabelText(`${unavailableTitle}. ${noSafetyVerification}`)).toBeNull();
      expectNotice(view, noDataTitle, noSafetyVerification);
    });

    api.overrides.delete('GET /api/pool/status');
    api.responses.set('GET /api/pool/status', apiPool);
    api.responses.set('GET /api/pool/devices', [{ ...net, status: 'Raised' }]);
    await act(async () => { expect(await view.current().refreshPoolStatus()).toBe(true); });
    await waitFor(() => {
      expect(view.current().poolDataSource).toBe('api');
      expect(view.current().poolStatus).toEqual(apiPool);
      expect(view.current().safetyNetDeviceStatus).toBe('Raised');
      expect(view.current().safetyNetUsingMock).toBe(false);
      expectNoNotice(view);
    });
    expect(api.calls.every((call) => call.method === 'GET')).toBe(true);
  });

  test('only device fallback is identified as demo and its label disappears when the device recovers', async () => {
    const api = installTransport();
    api.responses.set('GET /api/pool/status', apiPool);
    api.overrides.set('GET /api/pool/devices', () => { throw unavailable(); });
    mounted = await mountPoolNotice();
    const view = mounted;
    await waitFor(() => {
      expect(view.current().poolDataSource).toBe('api');
      expect(view.current().poolStatus).toEqual(apiPool);
      expect(view.current().safetyNetDeviceStatus).toBe('Lowered');
      expect(view.current().safetyNetUsingMock).toBe(true);
      expectNotice(view, deviceTitle, deviceDescription);
      expect(view.queryByText(noSafetyVerification)).toBeNull();
    }, { timeout: 10_000 });
    api.overrides.delete('GET /api/pool/devices');
    api.responses.set('GET /api/pool/devices', [{ ...net, status: 'Raised' }]);
    await act(async () => { expect(await view.current().refreshPoolStatus()).toBe(true); });
    await waitFor(() => {
      expect(view.current().safetyNetDeviceStatus).toBe('Raised');
      expect(view.current().safetyNetUsingMock).toBe(false);
      expectNoNotice(view);
    });
    expect(api.calls.every((call) => call.method === 'GET')).toBe(true);
  });

  test('failed refresh of cached API data does not incorrectly announce demo values', async () => {
    const api = installTransport('Raised');
    api.responses.set('GET /api/pool/status', apiPool);
    mounted = await mountPoolNotice();
    const view = mounted;
    await waitFor(() => {
      expect(view.current().poolDataSource).toBe('api');
      expect(view.current().safetyNetDeviceStatus).toBe('Raised');
      expect(view.current().poolFreshness.lastReceivedAt).not.toBeNull();
      expect(view.current().deviceFreshness.lastReceivedAt).not.toBeNull();
      expectNoNotice(view);
    });
    const received = view.current().poolFreshness.lastReceivedAt;
    const deviceReceived = view.current().deviceFreshness.lastReceivedAt;
    expect(received).toBe(view.client.getQueryState(getGetPoolStatusQueryKey())?.dataUpdatedAt);
    expect(deviceReceived).toBe(view.client.getQueryState(getGetPoolDevicesQueryKey())?.dataUpdatedAt);
    api.overrides.set('GET /api/pool/status', () => { throw unavailable(); });
    api.overrides.set('GET /api/pool/devices', () => { throw new TypeError('Native transport failed'); });
    let refreshed: boolean | undefined;
    await act(() => { void view.current().refreshPoolStatus().then((result) => { refreshed = result; }); });
    await waitFor(() => {
      expect(refreshed).toBe(false);
      expect(view.current().poolError).toBe(true);
      expect(view.current().poolDevicesError).toBe(true);
      expect(view.current().poolDataSource).toBe('api');
      expect(view.current().poolStatus).toEqual(apiPool);
      expect(view.current().safetyNetDeviceStatus).toBe('Raised');
      expect(view.current().safetyNetUsingMock).toBe(false);
      expectNoNotice(view);
      expect(view.current().poolFreshness).toEqual({ lastReceivedAt: received, refreshFailed: true, offlineState: 'none' });
      expect(view.current().deviceFreshness).toEqual({ lastReceivedAt: deviceReceived, refreshFailed: true, offlineState: 'none' });
      expect(view.getByTestId('pool-refresh-notice').props.accessibilityLabel)
        .toContain(`${formatApiReceipt(received)}. Values may be out of date.`);
      expect(view.getByTestId('device-refresh-notice').props.accessibilityLabel)
        .toContain(`${formatApiReceipt(deviceReceived)}. Safety Net status may be out of date.`);
    }, { timeout: 10_000 });
    // An optimistic write/rollback is a manual cache action, not an API fetch.
    await act(() => {
      view.client.setQueryData(getGetPoolDevicesQueryKey(), [{ ...net, status: 'Raised' }]);
    });
    expect(view.client.getQueryState(getGetPoolDevicesQueryKey())?.dataUpdatedAt).toBeGreaterThan(deviceReceived!);
    expect(view.current().deviceFreshness).toEqual({ lastReceivedAt: deviceReceived, refreshFailed: true, offlineState: 'none' });
    api.overrides.clear();
    await act(async () => { expect(await view.current().refreshPoolStatus()).toBe(true); });
    await waitFor(() => {
      expect(view.current().poolFreshness.refreshFailed).toBe(false);
      expect(view.current().deviceFreshness.refreshFailed).toBe(false);
      expect(view.current().poolFreshness.lastReceivedAt).toBeGreaterThan(received!);
      expect(view.current().deviceFreshness.lastReceivedAt).toBeGreaterThan(deviceReceived!);
      expect(view.queryByTestId('pool-refresh-notice')).toBeNull();
      expect(view.queryByTestId('device-refresh-notice')).toBeNull();
    });
    expect(api.calls.every((call) => call.method === 'GET')).toBe(true);
  });

  test.each(['pool', 'devices'] as const)('identifies only the failed %s refresh and clears it on recovery', async (target) => {
    const api = installTransport('Raised');
    api.responses.set('GET /api/pool/status', apiPool);
    mounted = await mountPoolNotice();
    const view = mounted;
    await waitFor(() => {
      expect(view.current().poolFreshness.lastReceivedAt).not.toBeNull();
      expect(view.current().deviceFreshness.lastReceivedAt).not.toBeNull();
    });
    const before = target === 'pool' ? view.current().poolFreshness : view.current().deviceFreshness;
    api.overrides.set(`GET /api/pool/${target === 'pool' ? 'status' : 'devices'}`, () => { throw unavailable(); });
    let refreshed: boolean | undefined;
    await act(() => { void view.current().refreshPoolStatus().then((result) => { refreshed = result; }); });
    await waitFor(() => {
      expect(refreshed).toBe(false);
      expect(view.current().poolDataSource).toBe('api');
      expect(view.current().poolFreshness.refreshFailed).toBe(target === 'pool');
      expect(view.current().deviceFreshness.refreshFailed).toBe(target === 'devices');
      const failed = target === 'pool' ? view.current().poolFreshness : view.current().deviceFreshness;
      expect(failed.lastReceivedAt).toBe(before.lastReceivedAt);
      const warning = view.getByTestId(target === 'pool' ? 'pool-refresh-notice' : 'device-refresh-notice');
      expect(warning.props.accessibilityLiveRegion).toBe('polite');
      expect(warning.props.accessibilityLabel).toContain(formatApiReceipt(before.lastReceivedAt));
      expect(view.queryByTestId(target === 'pool' ? 'device-refresh-notice' : 'pool-refresh-notice')).toBeNull();
      expectNoNotice(view);
    }, { timeout: 10_000 });
    api.overrides.clear();
    await act(async () => { await view.current().refreshPoolStatus(); });
    await waitFor(() => {
      expect(view.current().poolFreshness.refreshFailed).toBe(false);
      expect(view.current().deviceFreshness.refreshFailed).toBe(false);
      expect(view.queryByTestId('pool-refresh-notice')).toBeNull();
      expect(view.queryByTestId('device-refresh-notice')).toBeNull();
    });
    expect(api.calls.every((call) => call.method === 'GET')).toBe(true);
  });
});
