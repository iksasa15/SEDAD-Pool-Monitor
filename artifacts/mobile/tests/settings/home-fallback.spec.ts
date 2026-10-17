import type { Page, Route } from '@playwright/test';
import type { PoolStatus } from '@workspace/api-client-react';
import { test, expect } from './fixtures';

const recoveredPool: PoolStatus = {
  status: 'Warning', riskScore: 29, message: 'Recovered API pool reading',
  updatedAt: 'API recovery',
  sensorReading: {
    temperature: 31, salinity: 'Normal', depth: 1.8,
    cameraStatus: 'Offline', safetyNetStatus: 'Raised',
  },
};

async function expectReadings(page: Page, recovered = false) {
  await expect(page.getByText('Measurements', { exact: true }).last()).toBeVisible();
  const status = page.getByText('POOL STATUS', { exact: true }).last().locator('..');
  await expect(status).toContainText(recovered ? 'Warning' : 'Safe');
  const values = [
    ['Water temperature', recovered ? /31\s*°C/ : /28\s*°C/],
    ['Pool depth', recovered ? /1\.8\s*m/ : /1\.4\s*m/],
    ['Water salinity', recovered ? 'Normal' : 'Low'],
    ['Camera status', recovered ? 'Offline' : 'Online'],
  ] as const;
  for (const [label, value] of values) {
    const card = page.getByText(label, { exact: true }).last().locator('..');
    await expect(card).toBeVisible();
    if (typeof value === 'string') await expect(card.getByText(value, { exact: true })).toBeVisible();
    else await expect(card).toContainText(value);
  }
  await expect(page.getByTestId('home-safety-net-card').last()).toContainText(recovered ? 'Raised' : 'Lowered');
  await expect(page.getByText('Pool data is unavailable.', { exact: true })).toHaveCount(0);
  await expect(page.getByText('No pool data is available.', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Loading pool status…', { exact: true })).toHaveCount(0);
}

for (const fault of ['HTTP 503', 'network failure', 'null data', 'empty 204'] as const) {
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
      const homeURL = page.url();
      recovering = true;
      await page.getByTestId('refresh-pool-status').last().click();
      await expectReadings(page, true);
      await expect(page).toHaveURL(homeURL);
      // Normal tab navigation still works after recovery.
      await page.getByRole('tab', { name: 'Settings', exact: true }).click();
      await expect(page.getByText('Settings', { exact: true }).first()).toBeVisible();
      await page.getByRole('tab', { name: 'Home', exact: true }).click();
      await expectReadings(page, true);
      expect(writes).toEqual([]);
    } finally {
      await page.unrouteAll({ behavior: 'wait' });
    }
  });
}
