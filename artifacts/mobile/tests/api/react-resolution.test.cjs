const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');

test('mobile, shared API client, and React Query resolve the same React instance', () => {
  const mobileReact = require('react');
  const sharedRequire = createRequire(require.resolve('@workspace/api-client-react'));
  const queryRequire = createRequire(sharedRequire.resolve('@tanstack/react-query'));
  const nativeRequire = createRequire(require.resolve('react-native/package.json'));
  assert.equal(sharedRequire('react'), mobileReact);
  assert.equal(queryRequire('react'), mobileReact);
  assert.equal(nativeRequire('react'), mobileReact);
  assert.equal(require('react-test-renderer/package.json').version, mobileReact.version);
});
