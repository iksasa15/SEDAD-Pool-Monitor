import type { Route } from '@playwright/test';
import type { PoolStatus } from '@workspace/api-client-react';
import { test, expect } from './fixtures';
import { recoveredPool, expectReadings, expectApiSource } from './home-assertions';

for (const fault of ['HTTP 503', 'network failure', 'null data', 'empty 204', 'invalid reading'] as const) {
  test(`Home fallback: ${fault} keeps all mock readings; Refresh recovers API data`, async ({ page }) => {
    let recovering = false;
    const writes: string[] = [];
    page.on('request', (request) => {
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method()) &&
          new URL(request.url()).pathname.startsWith('/api/')) writes.push(request.method());
    });
    const matchesPool = (url: URL) => ['/api/pool/status', '/api/pool/devices'].includes(url.pathname);
    const handler = async (route: Route) => {
      if (route.request().method() !== 'GET') { await route.continue(); return; }
      const isStatus = new URL(route.request().url()).pathname === '/api/pool/status';
      if (!recovering) {
        if (fault === 'network failure') await route.abort('failed');
        else if (fault === 'HTTP 503') await route.fulfill({ status: 503, json: { error: 'Intentional Home test outage' } });
        else if (!isStatus) await route.fulfill({ json: [] });
        else if (fault === 'empty 204') await route.fulfill({ status: 204, body: '' });
        else if (fault === 'invalid reading') await route.fulfill({ json: { ...recoveredPool, sensorReading: {} } });
        else await route.fulfill({ json: null });
        return;
      }
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      // Project distinct readings onto real API responses in this browser only.
      // No saved sensors or family devices are changed.
      const data = await response.json();
      await route.fulfill({ response, json: isStatus ? { ...data, ...recoveredPool } :
        data.map((device: { type: string }) => device.type === 'Safety Net' ? { ...device, status: 'Raised' } : device) });
    };
    await page.route(matchesPool, handler);
    // Existing active demo alerts must not affect this read-only Home check.
    await page.route('**/api/alerts', (route) => route.fulfill({ json: [] }));
    try {
      await page.goto('/(tabs)');
      await expectReadings(page);
      const notice = page.getByTestId('pool-data-notice');
      await expect(notice).toBeVisible();
      await expect(notice).toHaveAttribute('aria-live', 'polite');
      await expect(notice).toContainText(fault === 'HTTP 503' || fault === 'network failure'
        ? 'Demo readings · API unavailable' : 'Demo readings · No usable API data');
      await expect(notice).toContainText('Pool safety is not verified.');
      await expect(page.getByText('Sample readings', { exact: true })).toBeVisible();
      await expect(page.getByText('DEMO · SAFE', { exact: true })).toBeVisible();
      await expect(page.getByText('LIVE · SAFE', { exact: true })).toHaveCount(0);
      await expect(page.getByText('All is calm. Enjoy your time together.', { exact: true })).toHaveCount(0);
      if (fault === 'HTTP 503') {
        await page.getByTestId('camera-expand').click();
        await expect(page.getByTestId('pool-image-viewer').getByText('DEMO · SAFE', { exact: true })).toBeVisible();
        await page.getByTestId('pool-image-close').click();
        await expect(page.getByTestId('pool-image-viewer')).toHaveCount(0);
      }
      const homeURL = page.url();
      recovering = true;
      await page.getByTestId('refresh-pool-status').last().click();
      await expectReadings(page, recoveredPool);
      await expectApiSource(page, recoveredPool.status);
      await expect(page).toHaveURL(homeURL);
      // Normal tab navigation still works after recovery.
      await page.getByRole('tab', { name: 'Settings', exact: true }).click();
      await expect(page.getByText('Settings', { exact: true }).first()).toBeVisible();
      await page.getByRole('tab', { name: 'Home', exact: true }).click();
      await expectReadings(page, recoveredPool);
      await expectApiSource(page, recoveredPool.status);
      expect(writes).toEqual([]);
    } finally {
      await page.unrouteAll({ behavior: 'wait' });
    }
  });
}

for (const fault of ['HTTP 503', 'network failure'] as const) {
  test(`Home cached readings: ${fault} during polling, Refresh and tab changes preserves API data until recovery`, async ({ page }) => {
    const initialPool: PoolStatus = {
      ...recoveredPool,
      // The saved device reports Raised independently of this sensor field.
      sensorReading: { ...recoveredPool.sensorReading, safetyNetStatus: 'Lowered' },
    };
    const newerPool: PoolStatus = {
      status: 'Safe', riskScore: 17, message: 'Newer API pool reading', updatedAt: 'Newer API response',
      sensorReading: {
        temperature: 30, salinity: 'High', depth: 1.6,
        cameraStatus: 'Online', safetyNetStatus: 'Raised',
      },
    };
    let phase: 'initial' | 'outage' | 'recovered' = 'initial';
    let completed = { status: 0, devices: 0 };
    const writes: string[] = [];
    page.on('request', (request) => {
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method()) &&
          new URL(request.url()).pathname.startsWith('/api/')) writes.push(request.method());
    });
    await page.route((url) => ['/api/pool/status', '/api/pool/devices'].includes(url.pathname), async (route) => {
      if (route.request().method() !== 'GET') { await route.continue(); return; }
      const key = new URL(route.request().url()).pathname === '/api/pool/status' ? 'status' : 'devices';
      if (phase === 'outage') {
        const attempts = completed;
        if (fault === 'network failure') await route.abort('failed');
        else await route.fulfill({ status: 503, json: { error: 'Intentional cached Home test outage' } });
        attempts[key]++;
        return;
      }
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      const data = await response.json();
      const pool = phase === 'initial' ? initialPool : newerPool;
      const netStatus = phase === 'initial' ? 'Raised' : 'Lowered';
      // Browser-only response projections: no database or device mutations.
      const devices = key === 'devices' ? [
        ...data.filter((device: { type: string }) => device.type !== 'Safety Net'),
        {
          ...data.find((device: { type: string }) => device.type === 'Safety Net'),
          id: 'home-cache-readonly-net', name: 'Safety Net', type: 'Safety Net',
          status: netStatus, lastSeen: 'API response',
        },
      ] : [];
      await route.fulfill({ response, json: key === 'status' ? { ...data, ...pool } : devices });
    });
    await page.route('**/api/alerts', (route) => route.fulfill({ json: [] }));
    try {
      await page.goto('/(tabs)');
      await expectReadings(page, initialPool, 'Raised');
      await expectApiSource(page, initialPool.status);
      await expect(page.getByTestId('pool-receipt-time')).toContainText('Received ');
      const receiptBeforeOutage = await page.getByTestId('pool-receipt-time').innerText();
      expect(receiptBeforeOutage).not.toContain(initialPool.updatedAt);
      const homeURL = page.url();
      // Catch transient empty/demo renders as well as the final stale state.
      const guard = await page.evaluateHandle(() => {
        const violations: string[] = [];
        const observer = new MutationObserver(() => {
          const text = document.body.textContent ?? '';
          if (/Pool data is unavailable|No pool data is available|Loading pool status/.test(text) ||
              !text.includes('Measurements')) violations.push('empty Home');
          if (/28\s*°C/.test(text)) violations.push('demo temperature');
          if (document.querySelector('[data-testid="home-safety-net-card"]')?.textContent?.includes('Lowered'))
            violations.push('saved net state replaced');
        });
        observer.observe(document.body, { subtree: true, childList: true, characterData: true });
        return { stop: () => { observer.disconnect(); return violations; } };
      });
      try {
        phase = 'outage';
        // Wait for an actual scheduled poll plus all three configured retries.
        // No Refresh click is used in this first failure cycle.
        await expect.poll(() => Math.min(completed.status, completed.devices), { timeout: 40_000 })
          .toBeGreaterThanOrEqual(4);
        // Let the completed request's query notifications render before checking.
        const settle = () => page.evaluate(() => new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        await settle();
        await expectReadings(page, initialPool, 'Raised');
        await expectApiSource(page, initialPool.status);
        const poolWarning = page.getByTestId('pool-refresh-notice');
        const deviceWarning = page.getByTestId('device-refresh-notice');
        await expect(poolWarning).toContainText('Saved pool readings · Refresh failed');
        await expect(poolWarning).toContainText(receiptBeforeOutage);
        await expect(poolWarning).toContainText('Values may be out of date.');
        await expect(poolWarning).toHaveAttribute('aria-live', 'polite');
        await expect(deviceWarning).toContainText('Saved device data · Refresh failed');
        await expect(deviceWarning).toContainText('Safety Net status may be out of date.');
        await expect(page.getByTestId('pool-receipt-time')).toHaveText(receiptBeforeOutage);
        const savedDeviceWarning = await deviceWarning.innerText();

        completed = { status: 0, devices: 0 };
        await page.getByTestId('refresh-pool-status').last().click();
        // Prove the button starts requests, rather than waiting for another poll.
        await expect.poll(() => Math.min(completed.status, completed.devices), { timeout: 3_000 })
          .toBeGreaterThanOrEqual(1);
        await expect.poll(() => Math.min(completed.status, completed.devices), { timeout: 15_000 })
          .toBeGreaterThanOrEqual(4);
        await settle();
        await expectReadings(page, initialPool, 'Raised');
        await expectApiSource(page, initialPool.status);
        await expect(page.getByTestId('pool-receipt-time')).toHaveText(receiptBeforeOutage);
        await expect(poolWarning).toContainText(receiptBeforeOutage);
        await expect(deviceWarning).toHaveText(savedDeviceWarning, { useInnerText: true });
        expect(await guard.evaluate((state) => state.stop())).toEqual([]);
      } finally {
        await guard.evaluate((state) => state.stop());
        await guard.dispose();
      }

      await expect(page).toHaveURL(homeURL);
      const savedPoolWarning = await page.getByTestId('pool-refresh-notice').innerText();
      const savedDeviceWarning = await page.getByTestId('device-refresh-notice').innerText();
      // Stop the Home-only transient-render guard before deliberately leaving
      // Home. Both endpoints remain faulted throughout these tab round trips.
      for (const tab of ['History', 'Settings'] as const) {
        await page.getByRole('tab', { name: tab, exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`/${tab.toLowerCase()}/?$`));
        await expect(page.getByText(tab === 'History'
          ? 'Family pool · Recent events' : 'Family pool · Account and preferences', { exact: true }).last()).toBeVisible();
        await page.getByRole('tab', { name: 'Home', exact: true }).click();
        await expect(page).toHaveURL(/\/(?:\(tabs\)\/?)?$/);
        await expectReadings(page, initialPool, 'Raised');
        await expectApiSource(page, initialPool.status);
        await expect(page.getByTestId('pool-receipt-time')).toHaveText(receiptBeforeOutage);
        // Once Home is visible, require notices to exist immediately rather
        // than waiting for another failed retry to recreate a cleared warning.
        expect(await page.getByTestId('pool-refresh-notice').count()).toBe(1);
        expect(await page.getByTestId('device-refresh-notice').count()).toBe(1);
        await expect(page.getByTestId('pool-refresh-notice')).toBeVisible();
        await expect(page.getByTestId('pool-refresh-notice')).toHaveText(savedPoolWarning, { useInnerText: true });
        await expect(page.getByTestId('device-refresh-notice')).toBeVisible();
        await expect(page.getByTestId('device-refresh-notice')).toHaveText(savedDeviceWarning, { useInnerText: true });
        expect(writes).toEqual([]);
      }
      // Expo may canonicalize the initial /(tabs) alias after tab navigation.
      const restoredHomeURL = page.url();
      phase = 'recovered';
      await page.getByTestId('refresh-pool-status').last().click();
      await expectReadings(page, newerPool, 'Lowered');
      await expectApiSource(page, newerPool.status);
      await expect(page.getByTestId('pool-refresh-notice')).toHaveCount(0);
      await expect(page.getByTestId('device-refresh-notice')).toHaveCount(0);
      await expect(page.getByTestId('pool-receipt-time')).not.toHaveText(receiptBeforeOutage);
      await expect(page.getByTestId('pool-receipt-time')).not.toContainText(newerPool.updatedAt);
      await expect(page).toHaveURL(restoredHomeURL);
      await page.getByRole('tab', { name: 'Settings', exact: true }).click();
      await expect(page.getByText('Settings', { exact: true }).first()).toBeVisible();
      await page.getByRole('tab', { name: 'Home', exact: true }).click();
      await expectReadings(page, newerPool, 'Lowered');
      await expectApiSource(page, newerPool.status);
      await expect(page.getByTestId('pool-refresh-notice')).toHaveCount(0);
      await expect(page.getByTestId('device-refresh-notice')).toHaveCount(0);
      expect(writes).toEqual([]);
    } finally {
      await page.unrouteAll({ behavior: 'wait' });
    }
  });
}

test('Home source: identifies demo Safety Net status while pool readings are API-backed', async ({ page }) => {
  let recovered = false;
  const writes: string[] = [];
  page.on('request', (request) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method()) &&
        new URL(request.url()).pathname.startsWith('/api/')) writes.push(request.method());
  });
  await page.route('**/api/pool/status', async (route) => {
    if (route.request().method() !== 'GET') { await route.continue(); return; }
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    await route.fulfill({ response, json: { ...await response.json(), ...recoveredPool } });
  });
  await page.route('**/api/pool/devices', async (route) => {
    if (route.request().method() !== 'GET') { await route.continue(); return; }
    if (!recovered) {
      await route.fulfill({ status: 503, json: { error: 'Intentional device-only outage' } });
      return;
    }
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    const data = await response.json();
    await route.fulfill({ response, json: [
      ...data.filter((device: { type: string }) => device.type !== 'Safety Net'),
      { id: 'home-source-readonly-net', name: 'Safety Net', type: 'Safety Net', status: 'Raised', lastSeen: 'API response' },
    ] });
  });
  await page.route('**/api/alerts', (route) => route.fulfill({ json: [] }));
  try {
    await page.goto('/(tabs)');
    const notice = page.getByTestId('pool-data-notice');
    await expect(notice).toContainText('Safety Net demo · Device API unavailable');
    await expect(notice).toContainText('Sample Safety Net status, not live device data.');
    await expectReadings(page, recoveredPool, 'Lowered');
    await expect(page.getByText('API · WARNING', { exact: true })).toBeVisible();
    // Preserve the actual API pool message when only the device value is demo.
    await expect(page.getByText(recoveredPool.message, { exact: true })).toBeVisible();
    recovered = true;
    await page.getByTestId('refresh-pool-status').click();
    await expectReadings(page, recoveredPool, 'Raised');
    await expectApiSource(page, recoveredPool.status);
    expect(writes).toEqual([]);
  } finally {
    await page.unrouteAll({ behavior: 'wait' });
  }
});
