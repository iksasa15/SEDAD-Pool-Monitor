import type { PoolStatus } from '@workspace/api-client-react';
import { test, expect } from './fixtures';
import { recoveredPool, expectReadings, expectApiSource } from './home-assertions';

test('Home offline: paused refresh keeps saved readings through reconnect until API data arrives', async ({ page, context }) => {
  let resuming = false;
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const requests = { status: 0, devices: 0 };
  const writes: string[] = [];
  const newer: PoolStatus = {
    ...recoveredPool, status: 'Safe', riskScore: 17, updatedAt: 'New API response',
    sensorReading: {
      temperature: 30, salinity: 'High', depth: 1.6, cameraStatus: 'Online', safetyNetStatus: 'Lowered',
    },
  };
  page.on('request', (request) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method()) &&
        new URL(request.url()).pathname.startsWith('/api/')) writes.push(request.method());
  });
  await page.route((url) => ['/api/pool/status', '/api/pool/devices'].includes(url.pathname), async (route) => {
    if (route.request().method() !== 'GET') { await route.continue(); return; }
    const key = new URL(route.request().url()).pathname === '/api/pool/status' ? 'status' : 'devices';
    requests[key]++;
    const resumed = resuming;
    if (resumed) await held;
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    const data = await response.json();
    const pool = resumed ? newer : recoveredPool;
    await route.fulfill({ response, json: key === 'status' ? { ...data, ...pool } : [
      ...data.filter((device: { type: string }) => device.type !== 'Safety Net'),
      {
        id: 'home-offline-readonly-net', name: 'Safety Net', type: 'Safety Net',
        status: pool.sensorReading.safetyNetStatus, lastSeen: 'API response',
      },
    ] });
  });
  await page.route('**/api/alerts', (route) => route.fulfill({ json: [] }));
  try {
    await page.goto('/(tabs)');
    await expectReadings(page, recoveredPool);
    await expectApiSource(page, recoveredPool.status);
    const homeURL = page.url();
    await expect(page.getByTestId('pool-receipt-time')).toContainText('Received ');
    const receipt = await page.getByTestId('pool-receipt-time').innerText();
    const before = { ...requests };
    await context.setOffline(true);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
    await page.getByTestId('refresh-pool-status').click();
    await expect(page.getByTestId('pool-refresh-notice')).toContainText('Pool refresh paused · Offline');
    await expect(page.getByTestId('device-refresh-notice')).toContainText('Device refresh paused · Offline');
    await expectReadings(page, recoveredPool);
    await expectApiSource(page, recoveredPool.status);
    await expect(page.getByTestId('pool-receipt-time')).toHaveText(receipt);
    expect(requests).toEqual(before);

    resuming = true;
    await context.setOffline(false);
    await expect.poll(() => Math.min(requests.status - before.status, requests.devices - before.devices)).toBeGreaterThanOrEqual(1);
    // The connection is back but both responses are deliberately still held.
    await expect(page.getByTestId('pool-refresh-notice')).toContainText('Pool refresh · Awaiting API data');
    await expect(page.getByTestId('device-refresh-notice')).toContainText('Device refresh · Awaiting API data');
    await expectReadings(page, recoveredPool);
    await expectApiSource(page, recoveredPool.status);
    await expect(page.getByTestId('pool-receipt-time')).toHaveText(receipt);
    await expect(page.getByTestId('pool-refresh-notice')).toContainText(receipt);
    await expect(page.getByTestId('pool-refresh-notice')).toHaveAttribute('aria-live', 'polite');

    release();
    await expectReadings(page, newer);
    await expectApiSource(page, newer.status);
    await expect(page.getByTestId('pool-refresh-notice')).toHaveCount(0);
    await expect(page.getByTestId('device-refresh-notice')).toHaveCount(0);
    await expect(page.getByTestId('pool-receipt-time')).toContainText('Received ');
    await expect(page).toHaveURL(homeURL);
    expect(writes).toEqual([]);
  } finally {
    release();
    await context.setOffline(false);
    await page.unrouteAll({ behavior: 'wait' });
  }
});
