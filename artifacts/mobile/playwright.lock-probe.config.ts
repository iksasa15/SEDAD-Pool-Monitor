import config from './playwright.config';

export default {
  ...config,
  testDir: './tests/release-lock/probe',
  timeout: 60_000,
};
