const { test } = require('node:test');
const assert = require('node:assert/strict');
const { cleanEnvironment, verifyAccount, checkOutputCredentials } = require('../../scripts/check-clean-publishing.cjs');

test('clean publishing does not inherit workspace login paths or unrelated secrets', () => {
  const source = {
    PATH: '/bin', HOME: '/workspace-home',
    EXPO_HOME: '/workspace-login', XDG_CONFIG_HOME: '/workspace-config',
    EXPO_TOKEN: 'synthetic-credential-not-a-real-token',
    REPLIT_EXPO_SESSION_SECRET: 'synthetic-preview-only',
    DATABASE_URL: 'not-for-the-mobile-build', CLERK_SECRET_KEY: 'not-forwarded',
    NODE_OPTIONS: '--require=workspace-hook', EXPO_PUBLIC_EXPO_TOKEN: 'must-not-forward',
    EXPO_PUBLIC_DOMAIN: 'pool.example.org', CLERK_PROXY_URL: '/api/__clerk',
  };
  const env = cleanEnvironment(source, '/isolated-home');
  assert.equal(env.HOME, '/isolated-home');
  assert.equal(env.EXPO_TOKEN, source.EXPO_TOKEN);
  assert.equal(env.EXPO_NO_DOTENV, '1');
  assert.equal(env.EXPO_PUBLIC_DOMAIN, source.EXPO_PUBLIC_DOMAIN);
  for (const key of ['EXPO_HOME', 'REPLIT_EXPO_SESSION_SECRET', 'DATABASE_URL',
    'CLERK_SECRET_KEY', 'NODE_OPTIONS', 'EXPO_PUBLIC_EXPO_TOKEN']) {
    assert.equal(env[key], undefined, key);
  }
});

test('absence of a token never falls back to the managed preview session', () => {
  const env = cleanEnvironment({ REPLIT_EXPO_SESSION_SECRET: 'synthetic-preview-only' }, '/isolated');
  assert.equal(env.EXPO_TOKEN, undefined);
  assert.equal(env.REPLIT_EXPO_SESSION_SECRET, undefined);
});

test('identity verification never adds, replaces, or accepts mismatched metadata', () => {
  const sdk = require('expo/package.json').version.split('.')[0] + '.0.0';
  const manifest = { extra: { expoGo: {}, expoClient: { sdkVersion: sdk } } };
  assert.throws(() => verifyAccount(manifest, 'fixture-account'), /identity differs/);
  assert.deepEqual(manifest.extra.expoGo, {});
  manifest.extra.expoGo.username = 'other-account';
  assert.throws(() => verifyAccount(manifest, 'fixture-account'), /identity differs/);
  manifest.extra.expoGo.username = 'fixture-account';
  const original = JSON.stringify(manifest);
  verifyAccount(manifest, 'fixture-account');
  assert.equal(JSON.stringify(manifest), original);
});

test('a matching identity cannot hide a wrong SDK', () => {
  const manifest = { extra: { expoGo: { username: 'fixture-account' },
    expoClient: { sdkVersion: '0.0.0' } } };
  assert.throws(() => verifyAccount(manifest, 'fixture-account'), /SDK/);
});

test('credential detection fails without revealing the credential', () => {
  const synthetic = 'synthetic-not-a-real-credential';
  assert.throws(() => checkOutputCredentials([
    { read: () => Buffer.from('prefix:' + synthetic) },
  ], synthetic), error => /credential was found/.test(error.message) && !error.message.includes(synthetic));
});

test('public identity metadata does not require or serialize a credential', () => {
  checkOutputCredentials([
    { read: () => Buffer.from('{"username":"fixture-account"}') },
  ], 'synthetic-not-a-real-credential');
});
