import config from './playwright.config';

export default {
  ...config,
  testDir: './tests/release-lock/integration',
  // The controller must not take the lock its child is about to test.
  globalSetup: undefined,
  timeout: 120_000,
};
