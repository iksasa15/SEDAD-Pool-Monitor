import { Platform } from 'react-native';
import { onlineManager } from '@tanstack/react-query';
import { act, cleanup, waitFor } from '@testing-library/react-native';
import type { PoolStatus } from '@workspace/api-client-react';
import { mockPoolStatus } from '@/data/mock-data';
import { installTransport, mountPoolNotice, net } from './harness';

const saved: PoolStatus = {
  ...mockPoolStatus, status: 'Warning', riskScore: 29,
  sensorReading: {
    temperature: 31, salinity: 'High', depth: 1.8, cameraStatus: 'Offline', safetyNetStatus: 'Raised',
  },
};
const newer: PoolStatus = {
  ...saved, status: 'Safe', riskScore: 17,
  sensorReading: { ...saved.sensorReading, temperature: 30, depth: 1.6, safetyNetStatus: 'Lowered' },
};

describe.each(['ios', 'android'] as const)('%s paused monitoring queries', (platform) => {
  let mounted: Awaited<ReturnType<typeof mountPoolNotice>> | undefined;
  let previousOnline: boolean;
  beforeEach(() => {
    previousOnline = onlineManager.isOnline();
    onlineManager.setOnline(true);
    jest.replaceProperty(Platform, 'OS', platform);
    jest.useFakeTimers();
  });
  afterEach(async () => {
    await cleanup();
    mounted?.client.clear();
    mounted = undefined;
    onlineManager.setOnline(previousOnline);
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test('pause and reconnect do not replace saved readings or advance their receipt times', async () => {
    const api = installTransport('Raised');
    api.responses.set('GET /api/pool/status', saved);
    mounted = await mountPoolNotice();
    const view = mounted;
    await waitFor(() => {
      expect(view.current().poolFreshness.lastReceivedAt).not.toBeNull();
      expect(view.current().deviceFreshness.lastReceivedAt).not.toBeNull();
    });
    const poolReceipt = view.current().poolFreshness.lastReceivedAt;
    const deviceReceipt = view.current().deviceFreshness.lastReceivedAt;
    const before = api.calls.filter((call) => ['/api/pool/status', '/api/pool/devices'].includes(call.path)).length;
    let refreshed: boolean | undefined;
    await act(() => {
      onlineManager.setOnline(false);
      void view.current().refreshPoolStatus().then((value) => { refreshed = value; });
    });
    await waitFor(() => {
      expect(view.current().poolFreshness).toEqual({ lastReceivedAt: poolReceipt, refreshFailed: false, offlineState: 'paused' });
      expect(view.current().deviceFreshness).toEqual({ lastReceivedAt: deviceReceipt, refreshFailed: false, offlineState: 'paused' });
      expect(view.getByText('Pool refresh paused · Offline')).toBeTruthy();
      expect(view.getByText('Device refresh paused · Offline')).toBeTruthy();
    });
    expect(api.calls.filter((call) => ['/api/pool/status', '/api/pool/devices'].includes(call.path))).toHaveLength(before);
    const pool = api.hold('GET', '/api/pool/status');
    const devices = api.hold('GET', '/api/pool/devices');
    await act(() => { onlineManager.setOnline(true); });
    await waitFor(() => {
      expect(view.current().poolFreshness.offlineState).toBe('awaiting-data');
      expect(view.current().deviceFreshness.offlineState).toBe('awaiting-data');
      expect(view.getByText('Pool refresh · Awaiting API data')).toBeTruthy();
      expect(view.getByText('Device refresh · Awaiting API data')).toBeTruthy();
      expect(view.current().poolDataSource).toBe('api');
      expect(view.current().poolStatus).toEqual(saved);
      expect(view.current().safetyNetDeviceStatus).toBe('Raised');
      expect(view.current().poolFreshness.lastReceivedAt).toBe(poolReceipt);
      expect(view.current().deviceFreshness.lastReceivedAt).toBe(deviceReceipt);
      expect(view.queryByTestId('pool-data-notice')).toBeNull();
    });
    expect(refreshed).toBeUndefined();
    await act(() => { jest.advanceTimersByTime(2_000); });
    await act(async () => {
      pool.resolve(newer);
      devices.resolve([{ ...net, status: 'Lowered' }]);
    });
    await waitFor(() => {
      expect(refreshed).toBe(true);
      expect(view.current().poolFreshness.offlineState).toBe('none');
      expect(view.current().deviceFreshness.offlineState).toBe('none');
      expect(view.current().poolFreshness.lastReceivedAt).toBeGreaterThan(poolReceipt!);
      expect(view.current().deviceFreshness.lastReceivedAt).toBeGreaterThan(deviceReceipt!);
      expect(view.current().poolStatus).toEqual(newer);
      expect(view.current().safetyNetDeviceStatus).toBe('Lowered');
      expect(view.queryByTestId('pool-refresh-notice')).toBeNull();
      expect(view.queryByTestId('device-refresh-notice')).toBeNull();
    });
    expect(api.calls.every((call) => call.method === 'GET')).toBe(true);
  });

  test('a resumed but unusable response does not clear the wait-for-data indication', async () => {
    const api = installTransport('Raised');
    api.responses.set('GET /api/pool/status', saved);
    mounted = await mountPoolNotice();
    const view = mounted;
    await waitFor(() => expect(view.current().poolFreshness.lastReceivedAt).not.toBeNull());
    const received = view.current().poolFreshness.lastReceivedAt;
    await act(() => {
      onlineManager.setOnline(false);
      void view.current().refreshPoolStatus();
    });
    await waitFor(() => expect(view.current().poolFreshness.offlineState).toBe('paused'));
    const pool = api.hold('GET', '/api/pool/status');
    await act(() => { onlineManager.setOnline(true); });
    await waitFor(() => expect(view.current().poolFreshness.offlineState).toBe('awaiting-data'));
    await act(() => { jest.advanceTimersByTime(2_000); });
    await act(async () => { pool.resolve(null); });
    await waitFor(() => {
      expect(view.current().poolDataSource).toBe('demo-no-data');
      expect(view.current().poolFreshness.lastReceivedAt).toBe(received);
      expect(view.current().poolFreshness.offlineState).toBe('awaiting-data');
      expect(view.getByText('Pool refresh · Awaiting API data')).toBeTruthy();
      expect(view.getByText('Demo readings · No usable API data')).toBeTruthy();
    });
    // Existing no-data selection is unchanged; only a usable fetch clears the
    // pause-recovery notice and establishes a new API receipt.
    api.overrides.delete('GET /api/pool/status');
    api.responses.set('GET /api/pool/status', newer);
    await act(async () => { await view.current().refreshPoolStatus(); });
    await waitFor(() => {
      expect(view.current().poolDataSource).toBe('api');
      expect(view.current().poolFreshness.offlineState).toBe('none');
      expect(view.current().poolFreshness.lastReceivedAt).toBeGreaterThan(received!);
      expect(view.queryByTestId('pool-refresh-notice')).toBeNull();
      expect(view.queryByTestId('pool-data-notice')).toBeNull();
    });
    expect(api.calls.every((call) => call.method === 'GET')).toBe(true);
  });
});
