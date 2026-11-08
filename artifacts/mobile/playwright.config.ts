import { defineConfig } from '@playwright/test';
import { resolve } from 'node:path';
import { settingsTargets, settingsBrowserPath, retainPrerequisiteFailure } from './tests/settings/release-prerequisites';
import { openEvidenceRun, finishEvidence } from './tests/settings/release-evidence';
import { statePath } from './tests/settings/release-auth';

const rootDir = resolve(__dirname, '../../generated-artifacts/settings-tests');
const run = openEvidenceRun(rootDir, process.env.SETTINGS_RELEASE_RUN_ID ?? '');
const outputDir = run.outputDir;
let targets: ReturnType<typeof settingsTargets>;
try { targets = settingsTargets(); } catch (error) {
  retainPrerequisiteFailure(outputDir, error instanceof Error ? error.message : 'Invalid development targets.');
  finishEvidence(run, 'failed', 'configuration');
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
  reporter: [
    ['list'],
    ['./tests/settings/release-evidence.ts', { rootDir, runId: run.runId }],
  ],
  metadata: { settingsEvidenceRoot: rootDir, settingsEvidenceRunId: run.runId },
  use: {
    baseURL: targets.appURL,
    viewport: { width: 402, height: 874 },
    browserName: 'chromium',
    // Authenticated traces can retain bearer tokens/cookies. Keep screenshots only.
    trace: 'off',
    storageState: statePath,
    screenshot: 'only-on-failure',
    serviceWorkers: 'block',
    launchOptions: {
      args: ['--mute-audio'],
      ...(executablePath ? { executablePath } : {}),
    },
  },
});
