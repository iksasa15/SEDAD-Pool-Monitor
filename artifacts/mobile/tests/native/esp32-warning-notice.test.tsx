
import React from 'react';
import { render } from '@testing-library/react-native';
import { Esp32TelemetryNotice } from '../../components/Esp32TelemetryNotice';

jest.useFakeTimers();

const createTelemetry = (overrides: Record<string, any> = {}) => ({
  row: {
    temperature: 25,
    tds: 80,
    voltage: 0.1,
    distance: null,
    water_depth: null,
    temperature_status: 'NORMAL',
    tds_status: 'NORMAL',
    ...overrides.row,
  },
  stale: false,
  demo: false,
  denied: false,
  title: 'ESP32 telemetry',
  recordedAt: '2026-12-01 20:00',
  ...overrides,
});

describe('ESP32 telemetry warning notices', () => {
  afterEach(() => {
    jest.clearAllTimers();
    jest.clearAllMocks();
  });

  afterAll(() => {
    jest.useRealTimers();
  });

  it('shows a high water temperature warning above 30°C', async () => {
    const result = await render(
      <Esp32TelemetryNotice
        telemetry={createTelemetry({
          row: { temperature: 31 },
        }) as any}
      />
    );

    expect(result.getByText('Warning: High Water Temperature')).toBeTruthy();
  });

  it('shows a high salinity warning above 120 ppm', async () => {
    const result = await render(
      <Esp32TelemetryNotice
        telemetry={createTelemetry({
          row: { tds: 130 },
        }) as any}
      />
    );

    expect(result.getByText('Warning: High Salinity')).toBeTruthy();
  });

  it('shows both warnings when both limits are exceeded', async () => {
    const result = await render(
      <Esp32TelemetryNotice
        telemetry={createTelemetry({
          row: { temperature: 31, tds: 130 },
        }) as any}
      />
    );

    expect(result.getByText('Warning: High Water Temperature')).toBeTruthy();
    expect(result.getByText('Warning: High Salinity')).toBeTruthy();
  });

  it('does not show warnings for stale readings', async () => {
    const result = await render(
      <Esp32TelemetryNotice
        telemetry={createTelemetry({
          stale: true,
          row: { temperature: 35, tds: 150 },
        }) as any}
      />
    );

    expect(result.queryByText('Warning: High Water Temperature')).toBeNull();
    expect(result.queryByText('Warning: High Salinity')).toBeNull();
  });

  it('does not show warnings for demo readings', async () => {
    const result = await render(
      <Esp32TelemetryNotice
        telemetry={createTelemetry({
          demo: true,
          row: { temperature: 35, tds: 150 },
        }) as any}
      />
    );

    expect(result.queryByText('Warning: High Water Temperature')).toBeNull();
    expect(result.queryByText('Warning: High Salinity')).toBeNull();
  });
});
