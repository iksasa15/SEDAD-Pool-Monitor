const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');
const routerRequire = createRequire(require.resolve('expo-router/package.json'));
const query = routerRequire('query-string');

test('actual Router dependency retains synchronous parse/stringify and auth return values', () => {
  const parsed = query.parse('return=%2Fhome%3Ftab%3Dpool&state=a%2Bb%2Fc%3D&name=Sam+Example&flag&tag=a&tag=b');
  assert.equal(parsed.return, '/home?tab=pool');
  assert.equal(parsed.state, 'a+b/c=');
  assert.equal(parsed.name, 'Sam Example');
  assert.equal(parsed.flag, null);
  assert.deepEqual(parsed.tag, ['a', 'b']);
  assert.deepEqual(query.parse(query.stringify(parsed)), parsed);
  assert.equal(query.parse('text=%E2%9C%93').text, '✓');
  assert.equal(query.parse('text=%D8%B3%D8%AF%D8%A7%D8%AF').text, 'سداد');
  assert.equal(typeof query.parseUrl, 'function');
});

test('malformed percent input is handled without throwing or losing normal parameters', () => {
  for (const value of ['%', '%zz', '%C3', '%FF', '%E0%A4%A', '%FE%FF', '%C0%AF']) {
    const result = query.parse(`valid=ok&text=${value}`);
    assert.equal(result.valid, 'ok');
    assert.equal(typeof result.text, 'string');
  }
});

test('patched decoder bounds adversarial parsing time in an isolated process', () => {
  const code = `
    const query = require(${JSON.stringify(routerRequire.resolve('query-string'))});
    const assert = require('node:assert/strict');
    const runs = Array.from({length: 16000}, (_, i) => encodeURIComponent(String.fromCodePoint(0x400 + i))).join('-');
    const parsed = query.parse('valid=ok&text=' + runs + '%zz');
    assert.equal(parsed.valid, 'ok');
    assert.equal(typeof parsed.text, 'string');
    query.parse('text=' + '%C3'.repeat(30000) + '%zz');
  `;
  const result = spawnSync(process.execPath, ['-e', code], { timeout: 5000, encoding: 'utf8' });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, 'Malformed input must not crash or exceed the process time bound');
});
