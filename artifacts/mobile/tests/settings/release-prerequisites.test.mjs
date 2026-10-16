import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  settingsTargets, checkSettingsPrerequisites,
} from './release-prerequisites.ts';

const valid = { SETTINGS_TEST_APP_URL: 'http://localhost:8081', SETTINGS_TEST_API_URL: 'http://127.0.0.1:8080/api' };
test('accepts explicit local development services and normalizes trailing slashes', () => {
  assert.deepEqual(settingsTargets({ ...valid, SETTINGS_TEST_APP_URL: 'http://localhost:8081/' }), {
    appURL: valid.SETTINGS_TEST_APP_URL, apiURL: valid.SETTINGS_TEST_API_URL,
  });
});
test('uses Replit development domains without inventing a published URL', () => {
  assert.deepEqual(settingsTargets({ REPLIT_EXPO_DEV_DOMAIN: 'sample.expo.replit.dev', REPLIT_DEV_DOMAIN: 'sample.replit.dev' }), {
    appURL: 'https://sample.expo.replit.dev', apiURL: 'https://sample.replit.dev/api',
  });
});
test('rejects production mode before making any request', () => {
  assert.throws(() => settingsTargets({ ...valid, NODE_ENV: 'production' }), /cannot run/);
});
for (const setting of ['SETTINGS_TEST_APP_URL', 'SETTINGS_TEST_API_URL']) {
  for (const value of [undefined, 'not a URL', 'https://published.replit.app', 'https://example.com', 'https://sample.replit.dev.evil.test', 'file:///tmp/app', 'http://user:password@localhost', 'http://localhost/?token=example']) {
    test(`rejects unsafe/missing ${setting}: ${value?.split(':')[0] ?? 'missing'}`, () => {
      assert.throws(() => settingsTargets({ ...valid, [setting]: value }));
    });
  }
}
test('runs all prerequisites on success', async () => {
  const reached = [];
  const dir = mkdtempSync(join(tmpdir(), 'settings-preflight-'));
  try {
    await checkSettingsPrerequisites(['browser', 'preview', 'database', 'API'].map((name) => ({
      name, remedy: 'Fix prerequisite.', check: async () => { reached.push(name); },
    })), dir);
    assert.deepEqual(reached, ['browser', 'preview', 'database', 'API']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
for (const failed of ['browser', 'preview', 'database', 'API']) {
  test(`${failed} failure blocks later work and retains an actionable sanitized diagnostic`, async () => {
    const reached = [];
    const dir = mkdtempSync(join(tmpdir(), 'settings-preflight-'));
    try {
      await assert.rejects(checkSettingsPrerequisites(['browser', 'preview', 'database', 'API', 'mutations'].map((name) => ({
        name, remedy: `Restore ${name} and retry.`,
        check: async () => { reached.push(name); if (name === failed) throw new Error('PRIVATE connection detail'); },
      })), dir), new RegExp(`${failed} unavailable`));
      assert.equal(reached.at(-1), failed);
      assert.ok(!reached.includes('mutations'));
      const retained = readFileSync(join(dir, 'preflight-failure.txt'), 'utf8');
      assert.match(retained, new RegExp(`Restore ${failed} and retry`));
      assert.ok(!retained.includes('PRIVATE'));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}
