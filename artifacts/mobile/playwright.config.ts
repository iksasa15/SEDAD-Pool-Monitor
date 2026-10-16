import { defineConfig } from '@playwright/test';
import { resolve } from 'node:path';
import { settingsTargets, settingsBrowserPath, retainPrerequisiteFailure } from './tests/settings/release-prerequisites';

const outputDir = resolve(__dirname, '../../generated-artifacts/settings-tests');
let targets: ReturnType<typeof settingsTargets>;
try { targets = settingsTargets(); } catch (error) {
  retainPrerequisiteFailure(outputDir, error instanceof Error ? error.message : 'Invalid development targets.');
  throw error;
}
const executablePath = settingsBrowserPath();

export default defineConfig({
  testDir: './tests/settings',
  testMatch: '**/*.spec.ts',
  globalSetup: './tests/settings/release-setup.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  outputDir,
  reporter: 'list',
  use: {
    baseURL: targets.appURL,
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
