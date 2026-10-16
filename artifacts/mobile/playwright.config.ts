import { defineConfig } from '@playwright/test';
import { existsSync } from 'node:fs';

const baseURL = process.env.SETTINGS_TEST_APP_URL ??
  (process.env.REPLIT_EXPO_DEV_DOMAIN ? `https://${process.env.REPLIT_EXPO_DEV_DOMAIN}` : undefined);
if (!baseURL) throw new Error('Set SETTINGS_TEST_APP_URL to the running Expo web preview.');
const host = new URL(baseURL).hostname;
if (host !== 'localhost' && host !== '127.0.0.1' && !host.endsWith('.replit.dev')) {
  throw new Error('Settings tests must use a local/development app preview, never production.');
}
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ??
  (existsSync('/repl/tools/bin/chromium') ? '/repl/tools/bin/chromium' : undefined);

export default defineConfig({
  testDir: './tests/settings',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  outputDir: '../../generated-artifacts/settings-tests',
  reporter: 'list',
  use: {
    baseURL,
    viewport: { width: 402, height: 874 },
    browserName: 'chromium',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    serviceWorkers: 'block',
    launchOptions: {
      args: ['--mute-audio'],
      ...(executablePath ? { executablePath } : {}),
    },
  },
});
