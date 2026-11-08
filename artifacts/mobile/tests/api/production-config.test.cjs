const { test } = require('node:test');
const assert = require('node:assert/strict');
const { productionConfig } = require('../../scripts/production-config.cjs');
const valid = {
  REPLIT_INTERNAL_APP_DOMAIN: 'pool.example.org',
  CLERK_PUBLISHABLE_KEY: `pk_live_${Buffer.from('clerk.pool.example.org$').toString('base64')}`,
  CLERK_PROXY_URL: '/api/__clerk',
};
test('production config uses managed live settings and constructs canonical proxy URL', () => {
  const config = productionConfig(valid);
  assert.equal(config.domain, 'pool.example.org');
  assert.equal(config.proxyUrl, 'https://pool.example.org/api/__clerk');
});
test('development domain fallback, test keys, mismatched Expo keys and missing proxy fail closed', () => {
  for (const changes of [
    { REPLIT_INTERNAL_APP_DOMAIN: '', REPLIT_DEV_DOMAIN: 'demo.replit.dev' },
    { REPLIT_INTERNAL_APP_DOMAIN: 'demo.replit.dev' },
    { REPLIT_INTERNAL_APP_DOMAIN: 'http://pool.example.org' },
    { REPLIT_INTERNAL_APP_DOMAIN: '127.0.0.1' },
    { CLERK_PUBLISHABLE_KEY: valid.CLERK_PUBLISHABLE_KEY.replace('live', 'test') },
    { CLERK_PUBLISHABLE_KEY: `pk_live_${Buffer.from('tenant.clerk.accounts.dev$').toString('base64')}` },
    { EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk_test_stale' },
    { CLERK_PROXY_URL: '' },
  ]) assert.throws(() => productionConfig({...valid, ...changes}));
});
