import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Page } from '@playwright/test';
import { test, expect, apiURL } from './fixtures';

function measurement(page: Page, label: string) {
  return page.getByText(label, { exact: true }).last().locator('..');
}

test('monitoring database: saved readings and device changes appear on refresh without changing cards', async ({
  page, request, owned, databaseReady: database,
}) => {
  const cameraId = `test-camera-${randomUUID()}`;
  const piId = `test-pi-${randomUUID()}`;
  const netId = `test-net-${randomUUID()}`;
  const readingId = `test-reading-${randomUUID()}`;
  const ids = [cameraId, piId, netId];
  ids.forEach((id) => owned.devices.add(id));
  try {
    // Fixture-owned primary devices exercise the real aggregate API. Earlier
    // creation dates select these test records, never overwrite family devices.
    await database.db.insert(database.poolDevices).values(ids.map((id, index) => ({
      id, name: ['Test camera', 'Test controller', 'Test net'][index],
      type: ['Camera', 'Raspberry Pi', 'Safety Net'][index],
      status: index === 2 ? 'Lowered' : 'Online',
      createdAt: new Date(-1), lastSeen: new Date(),
    })));
    await database.db.insert(database.piDeviceAssociations).values({
      piDeviceId: piId, cameraDeviceId: cameraId, safetyNetDeviceId: netId,
    });
    await database.db.insert(database.poolSensorReadings).values({
      id: readingId, deviceId: piId, recordedAt: new Date(),
      temperature: 31.5, salinity: 'High', depth: 1.8,
      cameraStatus: 'Online', safetyNetStatus: 'Lowered',
    });
    // Hide unrelated device cards in this browser only; persistence and the
    // aggregate pool response are served by the actual API/database.
    await page.route('**/api/pool/devices', async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      await route.fulfill({ response, json: data.filter((device: { id: string }) => ids.includes(device.id)) });
    });
    await page.goto('/(tabs)');
    await expect(measurement(page, 'Water temperature')).toContainText('31.5');
    await expect(measurement(page, 'Water salinity')).toContainText('High');
    await expect(measurement(page, 'Pool depth')).toContainText('1.8');
    await expect(measurement(page, 'Camera status')).toContainText('Online');
    await expect(page.getByTestId('home-safety-net-card').last()).toContainText('Lowered');
    expect((await request.patch(`${apiURL}/pool/sensor-readings/${readingId}`, {
      data: { temperature: 22.6, salinity: 'Normal', depth: 1.6 },
    })).status()).toBe(200);
    for (const [id, status] of [[cameraId, 'Offline'], [piId, 'Offline'], [netId, 'Raised']]) {
      expect((await request.patch(`${apiURL}/pool/devices/${id}`, { data: { status } })).status()).toBe(200);
    }
    await page.getByTestId('refresh-pool-status').last().click();
    await expect(measurement(page, 'Water temperature')).toContainText('22.6');
    await expect(measurement(page, 'Water salinity')).toContainText('Normal');
    await expect(measurement(page, 'Pool depth')).toContainText('1.6');
    await expect(measurement(page, 'Camera status')).toContainText('Offline');
    await expect(page.getByTestId('home-safety-net-card').last()).toContainText('Raised');
    await page.reload();
    // A real Clerk session survives refresh; no mock-login button should appear.
    await expect(page.getByTestId('home-account').last()).toBeVisible();
    await expect(measurement(page, 'Water temperature')).toContainText('22.6');
    await expect(measurement(page, 'Camera status')).toContainText('Offline');
    await expect(page.getByTestId('home-safety-net-card').last()).toContainText('Raised');
    await page.getByRole('tab', { name: 'Settings', exact: true }).click();
    await page.getByText('Connected devices', { exact: true }).click();
    await expect(page.getByLabel('Garden camera, Offline', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Raspberry Pi, Not connected', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Safety Net, Raised', { exact: true })).toBeVisible();
    await page.getByTestId('settings-modal-close').click();
    expect((await request.patch(`${apiURL}/pool/devices/${piId}`, { data: { status: 'Online' } })).status()).toBe(200);
    await page.getByText('Connected devices', { exact: true }).click();
    await expect(page.getByLabel('Raspberry Pi, Online', { exact: true })).toBeVisible();
    await page.getByTestId('settings-modal-close').click();
    await page.reload();
    await page.getByText('Connected devices', { exact: true }).click();
    await expect(page.getByLabel('Raspberry Pi, Online', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Garden camera, Offline', { exact: true })).toBeVisible();
    const aggregate = await request.get(`${apiURL}/pool/status`);
    expect(aggregate.status()).toBe(200);
    expect((await aggregate.json()).sensorReading).toMatchObject({
      temperature: 22.6, salinity: 'Normal', depth: 1.6, cameraStatus: 'Offline', safetyNetStatus: 'Raised',
    });
  } finally {
    await database.db.delete(database.piDeviceAssociations)
      .where(eq(database.piDeviceAssociations.piDeviceId, piId));
    await database.db.delete(database.poolSensorReadings).where(eq(database.poolSensorReadings.id, readingId));
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('monitoring database: unavailable API retains the existing local mock fallback', async ({ page }) => {
  await page.route('**/api/pool/status', (route) => route.fulfill({ status: 503, json: { error: 'Test outage' } }));
  await page.route('**/api/pool/devices', (route) => route.fulfill({ status: 503, json: { error: 'Test outage' } }));
  await page.goto('/(tabs)');
  await expect(measurement(page, 'Water temperature')).toContainText('28');
  await expect(measurement(page, 'Water salinity')).toContainText('Low');
  await expect(measurement(page, 'Pool depth')).toContainText('1.4');
  await expect(measurement(page, 'Camera status')).toContainText('Online');
  await expect(page.getByTestId('home-safety-net-card').last()).toContainText('Lowered');
  await page.getByRole('tab', { name: 'Settings', exact: true }).click();
  await page.getByText('Connected devices', { exact: true }).click();
  await expect(page.getByLabel('Garden camera, Online', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Raspberry Pi, Not connected', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Safety Net, Lowered', { exact: true })).toBeVisible();
});
