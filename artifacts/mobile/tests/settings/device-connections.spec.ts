import { test, expect, apiURL } from './fixtures';

test('device connections: configuration metadata is redacted and hardware stays disconnected', async ({ page, request }) => {
  const response = await request.get(`${apiURL}/pool/connections`);
  expect(response.status()).toBe(200);
  const data = await response.json();
  expect(data).toMatchObject({ hardwareEnabled: false, mockFallbackEnabled: true });
  expect(data.connections).toHaveLength(3);
  for (const connection of data.connections) {
    expect(Object.keys(connection).sort()).toEqual(['configured', 'id', 'label', 'message', 'status']);
    expect(['not-configured', 'invalid', 'not-connected']).toContain(connection.status);
  }
  expect(JSON.stringify(data)).not.toContain('://');
  await page.goto('/settings');
  await page.getByText('Connected devices', { exact: true }).click();
  const section = page.getByTestId('device-connection-settings');
  await expect(section).toContainText('Hardware disconnected');
  await expect(section).toContainText('Mock fallback enabled');
  for (const connection of data.connections) {
    await expect(page.getByTestId(`connection-setting-${connection.id}`)).toContainText(connection.label);
    await expect(page.getByTestId(`connection-setting-${connection.id}`)).toContainText(connection.message);
  }
  await expect(section.locator('input')).toHaveCount(0);
  await page.getByRole('button', { name: 'Close Connected devices', exact: true }).click();
  await expect(section).toHaveCount(0);
});

test('device connections: offline and invalid settings are clear and API errors retain mock monitoring', async ({ page }) => {
  let unavailable = false;
  let attempts = 0;
  await page.route('**/api/pool/connections', async (route) => {
    attempts += 1;
    if (unavailable) {
      await route.fulfill({ status: 503, json: { error: 'Test configuration outage' } });
      return;
    }
    await route.fulfill({ json: {
      hardwareEnabled: false, mockFallbackEnabled: true,
      connections: [
        { id: 'camera', label: 'Camera stream URL', configured: false, status: 'invalid',
          message: 'Invalid camera stream URL. Use HTTP, HTTPS, RTSP, or RTSPS. Mock fallback remains enabled.' },
        { id: 'raspberry-pi', label: 'Raspberry Pi API URL', configured: true, status: 'not-connected',
          message: 'Configured, but hardware is disconnected. No connection has been attempted. Mock fallback remains enabled.' },
        { id: 'sensors', label: 'Sensor API URL', configured: false, status: 'not-configured',
          message: 'Sensor API URL is not configured. Mock fallback remains enabled.' },
      ],
    } });
  });
  await page.route('**/api/pool/devices', async (route) => {
    const response = await route.fetch();
    const devices = await response.json();
    await route.fulfill({ response, json: devices.map((device: Record<string, unknown>) => ({ ...device, status: 'Offline' })) });
  });
  await page.goto('/settings');
  await page.getByText('Connected devices', { exact: true }).click();
  const section = page.getByTestId('device-connection-settings');
  await expect(section).toContainText('Camera is marked offline in saved mock data');
  await expect(section).toContainText('Raspberry Pi is marked offline in saved mock data');
  await expect(section).toContainText('Safety Net is marked offline in saved mock data');
  await expect(page.getByTestId('connection-setting-camera')).toContainText('Invalid');
  await expect(page.getByTestId('connection-setting-raspberry-pi')).toContainText('Not connected');
  await expect(page.getByTestId('connection-setting-sensors')).toContainText('Not configured');
  unavailable = true;
  await page.getByTestId('settings-modal-close').click();
  await page.getByText('Connected devices', { exact: true }).click();
  await expect(section).toContainText('Connection settings could not be loaded. Mock fallback remains enabled.');
  const previousAttempts = attempts;
  await page.getByRole('button', { name: 'Retry device connection settings', exact: true }).click();
  await expect.poll(() => attempts).toBeGreaterThan(previousAttempts);
  await page.getByTestId('settings-modal-close').click();
  await page.getByRole('tab', { name: 'Home', exact: true }).click();
  await expect(page.getByText('Water temperature', { exact: true }).last()).toBeVisible();
});
