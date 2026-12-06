import { expect, type Page } from '@playwright/test';
import type { PoolStatus } from '@workspace/api-client-react';

export const recoveredPool: PoolStatus = {
  status: 'Warning',
  riskScore: 29,
  message: 'Recovered API pool reading',
  updatedAt: 'API recovery',
  sensorReading: {
    temperature: 31,
    salinity: 'Normal',
    depth: 1.8,
    cameraStatus: 'Offline',
    safetyNetStatus: 'Raised',
  },
};

const mockReadings: Pick<PoolStatus, 'status' | 'sensorReading'> = {
  status: 'Safe',
  sensorReading: {
    temperature: 28,
    salinity: 'Low',
    depth: 1.4,
    cameraStatus: 'Online',
    safetyNetStatus: 'Lowered',
  },
};

export async function expectReadings(
  page: Page,
  pool: Pick<PoolStatus, 'status' | 'sensorReading'> = mockReadings,
  netStatus = pool.sensorReading.safetyNetStatus,
) {
  const reading = pool.sensorReading;
  const measurement = (value: number, unit: string) =>
    new RegExp(`^${String(value).replaceAll('.', '\\.')}\\s*${unit}$`);

  await expect(page.getByText('Measurements', { exact: true }).last()).toBeVisible();

  // Legacy pool status is not an enabled monitoring assessment.
  await expect(page.getByTestId('pool-monitoring-assessment').last()).toHaveText('Unknown');

  // Temperature and TDS are ESP32 measurements, not PoolStatus measurements.
  // Their exact values are verified by the dedicated ESP32 tests.
  await expect(page.getByText(/^Water temperature(?: · Demo)?$/, { exact: false }).last()).toBeVisible();
  await expect(page.getByText(/^(?:TDS|TDS · Demo unavailable)$/).last()).toBeVisible();

  const values = [
    ['Pool depth', measurement(reading.depth, 'm')],
    ['Water salinity', reading.salinity],
    ['Camera status', reading.cameraStatus],
  ] as const;

  for (const [label, value] of values) {
    const card = page.getByText(label, { exact: true }).last().locator('..');
    await expect(card).toBeVisible();
    await expect(card.getByText(value, { exact: true })).toBeVisible();
  }

  await expect(page.getByTestId('home-safety-net-card').last()).toContainText(netStatus);
  await expect(page.getByText('Pool data is unavailable.', { exact: true })).toHaveCount(0);
  await expect(page.getByText('No pool data is available.', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Loading pool status…', { exact: true })).toHaveCount(0);
}

export async function expectApiSource(
  page: Page,
  _legacyStatus: PoolStatus['status'],
) {
  await expect(page.getByTestId('pool-data-notice')).toHaveCount(0);
  await expect(page.getByText('API · UNKNOWN', { exact: true }).last()).toBeVisible();
  await expect(page.getByText('Sample readings', { exact: true })).toHaveCount(0);
}
