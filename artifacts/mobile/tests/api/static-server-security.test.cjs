const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

test('production server serves only indexed build files and platform manifests', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sedad-static-security-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'server/templates'), { recursive: true });
  fs.copyFileSync(path.resolve(__dirname, '../../server/serve.js'), path.join(root, 'server/serve.js'));
  fs.copyFileSync(path.resolve(__dirname, '../../server/templates/landing-page.html'),
    path.join(root, 'server/templates/landing-page.html'));
  fs.writeFileSync(path.join(root, 'app.json'), JSON.stringify({ expo: { name: 'Pool fixture' } }));
  for (const platform of ['ios', 'android']) {
    fs.mkdirSync(path.join(root, 'static-build', platform), { recursive: true });
    fs.writeFileSync(path.join(root, 'static-build', platform, 'manifest.json'),
      JSON.stringify({ platform }));
  }
  fs.writeFileSync(path.join(root, 'static-build/app.js'), 'safe bundle');
  fs.writeFileSync(path.join(root, 'static-build/.env'), 'hidden fixture');
  fs.writeFileSync(path.join(root, 'outside.txt'), 'outside fixture');
  fs.symlinkSync(path.join(root, 'outside.txt'), path.join(root, 'static-build/link.txt'));
  const reservation = net.createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const child = spawn(process.execPath, [path.join(root, 'server/serve.js')], {
    env: { PATH: process.env.PATH, PORT: String(port), BASE_PATH: '/mobile/' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    }
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Fixture server startup timed out')), 10000);
    child.once('error', reject);
    child.once('exit', () => { clearTimeout(timer); reject(new Error('Fixture server exited early')); });
    child.stdout.on('data', data => {
      if (String(data).includes('Serving static Expo build')) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  const base = `http://127.0.0.1:${port}`;
  await t.test('landing, normal bundle and both manifests remain available', async () => {
    const landing = await fetch(`${base}/mobile/`);
    assert.equal(landing.status, 200);
    assert.match(await landing.text(), /Pool fixture/);
    assert.equal(await (await fetch(`${base}/mobile/app.js`)).text(), 'safe bundle');
    for (const platform of ['ios', 'android']) {
      const response = await fetch(`${base}/mobile/manifest`, { headers: { 'expo-platform': platform } });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('expo-protocol-version'), '1');
      assert.deepEqual(await response.json(), { platform });
    }
  });
  await t.test('traversal, hidden files, symlinks and lookalike prefixes are denied', async () => {
    for (const suffix of [
      '/mobile/%2e%2e%2foutside.txt', '/mobile/../outside.txt',
      '/mobile/..%5coutside.txt', '/mobile/.env', '/mobile/link.txt',
      '/mobile-other/app.js', '/mobile/ios/../../outside.txt',
    ]) {
      const response = await fetch(base + suffix);
      assert.equal(response.status, 404, suffix);
      assert.doesNotMatch(await response.text(), /outside fixture|hidden fixture/);
    }
    const response = await fetch(`${base}/mobile/manifest`, {
      headers: { 'expo-platform': '../outside.txt' },
    });
    assert.equal(response.status, 404);
  });
  await t.test('malformed encoding is visible and does not crash the server', async () => {
    assert.equal((await fetch(`${base}/mobile/%E0%A4%A`)).status, 400);
    assert.equal((await fetch(`${base}/mobile/`)).status, 200);
  });
  await t.test('an indexed file replaced by a symlink is denied without a crash', async () => {
    fs.unlinkSync(path.join(root, 'static-build/app.js'));
    fs.symlinkSync(path.join(root, 'outside.txt'), path.join(root, 'static-build/app.js'));
    assert.equal((await fetch(`${base}/mobile/app.js`)).status, 404);
    assert.equal((await fetch(`${base}/mobile/`)).status, 200);
  });
});
