import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import type { Esp32Telemetry } from '@workspace/api-client-react';
import { getGetEsp32TelemetryQueryKey } from '@workspace/api-client-react';
import { customFetch } from '../../../../lib/api-client-react/src/custom-fetch';
import { HomeScreen } from '@/screens/HomeScreen';
import { UserSessionContext } from '@/context/UserSession';
import { mockPoolStatus } from '@/data/mock-data';
import { latestTelemetry, telemetryIsStale, TELEMETRY_STALE_MS } from '@/hooks/use-esp32-telemetry';

jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: (callback: () => void) => require('react').useEffect(callback, [callback]),
}));

jest.mock('react-native-gesture-handler', () => ({
  GestureDetector: ({ children }: { children: React.ReactNode }) => children,
  Gesture: { Pinch: () => ({ onBegin() { return this; }, onUpdate() { return this; } }) },
}));

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: require('react-native').View,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// Only native animation transport is stubbed; Home, viewer and PoolScene render real code.
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: { View: require('react-native').View },
  useSharedValue: (value: number) => ({ value }),
  useAnimatedStyle: (factory: () => unknown) => factory(),
}));

jest.mock('@/components/SafetyNetControlModal', () => ({ SafetyNetControlModal: () => null }));
jest.mock('@/context/AppContext', () => ({
  useAppData: () => mockContext,
}));

const now = Date.parse('2026-11-17T10:00:00Z');

const pi = {
  id: 'test-pi',
  name: 'Pi',
  type: 'Raspberry Pi',
  status: 'Online',
  lastSeen: new Date(now).toISOString(),
  createdAt: new Date(now).toISOString(),
  updatedAt: new Date(now).toISOString(),
};

const mockContext = {
  poolStatus: mockPoolStatus,
  poolDataSource: 'api',
  poolFreshness: { lastReceivedAt: now, refreshFailed: false, offlineState: 'none' },
  deviceFreshness: { lastReceivedAt: now, refreshFailed: false, offlineState: 'none' },
  poolLoading: false,
  poolError: false,
  poolDevices: [pi],
  poolDevicesUsingMock: false,
  refreshPoolStatus: jest.fn(async () => true),
  triggerEmergencyAlert: jest.fn(async () => {}),
  safetyNetDeviceStatus: 'Lowered',
  safetyNetUsingMock: false,
  raiseSafetyNet: jest.fn(),
  lowerSafetyNet: jest.fn(),
};

const session = {
  userId: 'approved-fixture',
  name: 'Fixture Owner',
  role: 'Owner',
  setName: jest.fn(),
  signOut: jest.fn(async () => {}),
};

const reading: Esp32Telemetry = {
  id: 'sample',
  deviceId: pi.id,
  recordedAt: new Date(now).toISOString(),
  temperature: 29.25,
  tds: 612,
  voltage: 1.4,
  distance: null,
  water_depth: null,
  temperature_status: 'reported-temp-status',
  tds_status: 'reported-tds-status',
  distance_status: 'unavailable',
  ai_status: 'inactive',
  net_status: 'unknown',
};

let response: unknown;
let failure: Error | null;
let client: QueryClient;

async function mount() {
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });

  return render(
    <QueryClientProvider client={client}>
      <UserSessionContext.Provider value={session}>
        <HomeScreen />
      </UserSessionContext.Provider>
    </QueryClientProvider>,
  );
}

async function refresh() {
  await act(async () => {
    await client.refetchQueries({ queryKey: getGetEsp32TelemetryQueryKey() });
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(now);
  response = [reading];
  failure = null;
  mockContext.poolDevices = [pi];
  mockContext.poolDevicesUsingMock = false;

  jest.mocked(customFetch).mockImplementation(async (path, options) => {
    if (path === '/api/pool/monitoring-status' && options?.method === 'GET') {
      return {
        assessment: 'Unknown',
        scope: 'configured-sensor-monitoring',
        engineState: 'disabled',
        evaluatedAt: null,
        reasons: ['Disabled fixture'],
        physicalSampleFreshnessVerified: false,
        manualTestAlertsAvailable: true,
      } as never;
    }

    if (path !== '/api/pool/esp32-telemetry' || options?.method !== 'GET') {
      throw new Error('Unexpected request; offline tests permit only telemetry GET');
    }

    if (failure) throw failure;
    return response as never;
  });
});

afterEach(async () => {
  await cleanup();
  client?.clear();
  jest.clearAllTimers();
  jest.useRealTimers();
});

test('dashboard shows API temperature, TDS, Riyadh save time and raw diagnostics without null-to-zero conversion', async () => {
  const view = await mount();

  await waitFor(() => expect(view.getByText('ESP32 readings · API')).toBeTruthy());
  expect(view.getByText('29.25', { exact: false })).toBeTruthy();
  expect(view.getByText('612', { exact: false })).toBeTruthy();
  expect(view.getByText('TDS')).toBeTruthy();
  expect(view.getByTestId('esp32-recorded-at').props.children.join('')).toContain('13:00:00 (Asia/Riyadh)');
  expect(view.getByText('Pool depth · Unavailable')).toBeTruthy();
  expect(view.getByText(/Distance unavailable.*Depth unavailable/)).toBeTruthy();
  expect(view.getByText(/reported-temp-status.*reported-tds-status/)).toBeTruthy();
  expect(view.getByText('Water salinity')).toBeTruthy();
  expect(view.getByLabelText('Test Emergency Alert')).toBeTruthy();
  expect(view.getByTestId('home-safety-net-card')).toBeTruthy();
  expect(view.getByTestId('pool-monitoring-assessment').props.children).toBe('Unknown');
  expect(view.getByTestId('pool-monitoring-message').props.children).toContain('disabled');

  // Legacy pool fixture says Safe/risk 12; neither may become a safety assessment.
  expect(view.queryByText('Safe')).toBeNull();
  expect(jest.mocked(customFetch).mock.calls.every(([, options]) => options?.method === 'GET')).toBe(true);
});

test('opening the actual camera viewer keeps legacy Safe data Unknown in both scenes', async () => {
  const view = await mount();

  await waitFor(() => expect(view.getByText('ESP32 readings · API')).toBeTruthy());

  // The existing disconnected-camera scene labels its assessment separately from API data.
  expect(view.getByText('POOL STATUS · UNKNOWN')).toBeTruthy();
  await fireEvent.press(view.getByLabelText('Open pool view'));
  expect(view.getByTestId('pool-image-viewer')).toBeTruthy();
  expect(view.getAllByText('POOL STATUS · UNKNOWN')).toHaveLength(2);
  expect(view.queryByText(/API · SAFE|DEMO · SAFE/)).toBeNull();
  await fireEvent.press(view.getByLabelText('Close full-screen camera viewer'));
  expect(view.queryByTestId('pool-image-viewer')).toBeNull();
});

test('an unchanged reading becomes stale even while GET requests succeed', async () => {
  const view = await mount();

  await waitFor(() => expect(view.getByText('ESP32 readings · API')).toBeTruthy());
  await act(async () => {
    jest.advanceTimersByTime(TELEMETRY_STALE_MS + 5_000);
  });
  await waitFor(() => expect(view.getByText('Saved ESP32 readings · Stale')).toBeTruthy());
  expect(view.getByText('612', { exact: false })).toBeTruthy();
  expect(view.getByTestId('esp32-recorded-at').props.children.join('')).toContain('13:00:00');
});

test.each([[], null, [{ ...reading, temperature: null }]])(
  'preserves the last valid reading after an unusable refresh: %p',
  async data => {
    const view = await mount();

    await waitFor(() => expect(view.getByText('ESP32 readings · API')).toBeTruthy());
    response = data;
    await refresh();

    await waitFor(() => expect(view.getByText('Saved ESP32 readings · Refresh unavailable')).toBeTruthy());
    expect(view.getByText('612', { exact: false })).toBeTruthy();
    expect(view.queryByText(/Demo fallback/)).toBeNull();
  },
);

test('failed refresh retains values and refresh button recovers with a newer reading', async () => {
  const view = await mount();

  await waitFor(() => expect(view.getByText('ESP32 readings · API')).toBeTruthy());
  failure = Object.assign(new Error('Offline fixture'), { status: 503 });
  await refresh();

  await waitFor(() => expect(view.getByText('Saved ESP32 readings · Refresh unavailable')).toBeTruthy());
  failure = null;
  jest.setSystemTime(now + 5_000);
  response = [{
    ...reading,
    temperature: 30.5,
    tds: 650,
    recordedAt: new Date(now + 5_000).toISOString(),
  }];

  await fireEvent.press(view.getByTestId('refresh-pool-status'));
  await waitFor(() => expect(view.getByText('650', { exact: false })).toBeTruthy());
  expect(view.getByTestId('esp32-recorded-at').props.children.join('')).toContain('13:00:05');
  expect(mockContext.refreshPoolStatus).toHaveBeenCalled();
});

test.each(['empty', 'unavailable'])(
  'initial %s response labels demo temperature without inventing TDS',
  async mode => {
    response = [];
    if (mode === 'unavailable') failure = new TypeError('Offline fixture');

    const view = await mount();

    await waitFor(() => expect(view.getByText('Demo fallback · No usable ESP32 readings')).toBeTruthy());
    expect(view.getByText('Water temperature · Demo')).toBeTruthy();
    expect(view.getByText('TDS · Demo unavailable')).toBeTruthy();
    expect(view.queryByTestId('esp32-recorded-at')).toBeNull();
    expect(view.queryByText('612', { exact: false })).toBeNull();
  },
);

test.each([401, 403])(
  'HTTP %s never falls back to demo or keeps cached telemetry visible',
  async status => {
    const view = await mount();

    await waitFor(() => expect(view.getByText('ESP32 readings · API')).toBeTruthy());
    failure = Object.assign(new Error('Denied fixture'), { status });
    await refresh();

    await waitFor(() => expect(view.getByText(status === 401 ? 'Sign in to view telemetry' : 'Pool access pending')).toBeTruthy());
    expect(view.queryByText('612', { exact: false })).toBeNull();
    expect(view.queryByText(/Demo fallback/)).toBeNull();
    expect(view.queryByTestId('esp32-recorded-at')).toBeNull();
  },
);

test('ambiguous devices do not issue a telemetry request', async () => {
  mockContext.poolDevices = [pi, { ...pi, id: 'another-pi' }];

  const view = await mount();

  expect(view.getByText('ESP32 readings · Device not identified')).toBeTruthy();
  expect(jest.mocked(customFetch).mock.calls.some(([path]) => path === '/api/pool/esp32-telemetry')).toBe(false);
});

test('mock device metadata permits labeled demo fallback, never a guessed hardware request', async () => {
  mockContext.poolDevicesUsingMock = true;

  const view = await mount();

  expect(view.getByText('Demo fallback · No usable ESP32 readings')).toBeTruthy();
  expect(view.getByText('Water temperature · Demo')).toBeTruthy();
  expect(jest.mocked(customFetch).mock.calls.some(([path]) => path === '/api/pool/esp32-telemetry')).toBe(false);
});

test('out-of-order responses do not replace a newer saved reading', async () => {
  const view = await mount();

  await waitFor(() => expect(view.getByText('ESP32 readings · API')).toBeTruthy());
  response = [{ ...reading, tds: 100, recordedAt: '2026-11-16T00:00:00Z' }];
  await refresh();

  expect(view.getByText('612', { exact: false })).toBeTruthy();
  expect(view.getByTestId('esp32-recorded-at').props.children.join('')).toContain('13:00:00');
});

test('both old and future server timestamps are flagged stale', () => {
  expect(telemetryIsStale(reading, now)).toBe(false);
  expect(telemetryIsStale(reading, now + TELEMETRY_STALE_MS)).toBe(true);
  expect(telemetryIsStale({ ...reading, recordedAt: new Date(now + 60_000).toISOString() }, now)).toBe(true);
});

test('selection ignores unrelated devices, malformed values and array ordering, preserving zero as a real numeric value', () => {
  expect(latestTelemetry([
    { ...reading, deviceId: 'other', recordedAt: '2030-01-01T00:00:00Z' },
    { ...reading, recordedAt: 'invalid' },
    { ...reading, tds: NaN },
    { ...reading, temperature: null },
    { ...reading, distance: undefined },
    { ...reading, temperature: 0, tds: 0 },
    { ...reading, recordedAt: '2026-11-16T00:00:00Z' },
  ], pi.id)).toEqual({ ...reading, temperature: 0, tds: 0 });

  expect(latestTelemetry([reading], 'other')).toBeNull();
});
