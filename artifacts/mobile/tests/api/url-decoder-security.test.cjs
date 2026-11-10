const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const router = require('expo-router/package.json');

test('SDK 58 Router no longer brings back the vulnerable query-string decoder chain', () => {
  assert.match(router.version, /^58\./);
  assert.equal(router.dependencies['query-string'], undefined);
  assert.equal(router.dependencies['decode-uri-component'], undefined);
});

// Native tests separately exercise Router's actual fork parser/serializer.
// These exercise the standard URL query semantics, not a substitute Router.
test('standard URL queries preserve encoded auth return values and malformed input safely', () => {
  const parsed = new URLSearchParams('return=%2Fhome%3Ftab%3Dpool&state=a%2Bb%2Fc%3D&name=Sam+Example&tag=a&tag=b');
  assert.equal(parsed.get('return'), '/home?tab=pool');
  assert.equal(parsed.get('state'), 'a+b/c=');
  assert.equal(parsed.get('name'), 'Sam Example');
  assert.deepEqual(parsed.getAll('tag'), ['a', 'b']);
  assert.equal(new URLSearchParams(parsed.toString()).get('state'), 'a+b/c=');
  assert.equal(new URLSearchParams('text=%D8%B3%D8%AF%D8%A7%D8%AF').get('text'), 'سداد');
  for (const value of ['%', '%zz', '%C3', '%FF', '%E0%A4%A', '%FE%FF', '%C0%AF']) {
    assert.equal(new URLSearchParams(`valid=ok&text=${value}`).get('valid'), 'ok');
  }
});

test('standard parser bounds adversarial query processing in a separate Node process', () => {
  const result = spawnSync(process.execPath, ['-e', `
    const value = Array.from({length: 16000}, (_, i) => '%' + i.toString(16) + '%FF').join('');
    const query = new URLSearchParams('text=' + value + '&valid=ok');
    if (query.get('valid') !== 'ok') process.exit(1);
  `], { timeout: 5000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr?.toString());
});
