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
  fs.copyFileSync(path.resolve(__dirname, '../../server/build-files.cjs'), path.join(root, 'server/build-files.cjs'));
  fs.copyFileSync(path.resolve(__dirname, '../../server/templates/landing-page.html'),
    path.join(root, 'server/templates/landing-page.html'));
  fs.writeFileSync(path.join(root, 'app.json'), JSON.stringify({ expo: { name: 'Pool fixture' } }));
  for (const platform of ['ios', 'android']) {
    fs.mkdirSync(path.join(root, 'static-build', platform), { recursive: true });
    fs.writeFileSync(path.join(root, 'static-build', platform, 'manifest.json'),
      JSON.stringify({ platform, launchAsset: { url: 'https://pool.example/mobile/app.js' }, assets: [] }));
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
      assert.equal((await response.json()).platform, platform);
    }
  });
  await t.test('iOS negotiation works at root and prefixed QR/manifest routes', async () => {
    for (const route of ['/', '/manifest', '/mobile', '/mobile/', '/mobile/manifest']) {
      const response = await fetch(base + route, {
        headers: { 'expo-platform': 'ios', 'expo-protocol-version': '1', accept: 'application/expo+json,application/json' },
      });
      assert.equal(response.status, 200, route);
      const manifest = await response.json();
      assert.equal(manifest.platform, 'ios');
      assert.equal((await fetch(base + new URL(manifest.launchAsset.url).pathname)).status, 200);
    }
    assert.equal((await fetch(`${base}/mobile/ios/manifest.json`)).status, 200);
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

test('incomplete production catalogues fail validation instead of advertising a broken QR', () => {
  const { validateExpoBuild } = require('../../server/build-files.cjs');
  assert.throws(() => validateExpoBuild(new Map()), /Missing required ios manifest/);
  const files = new Map();
  const manifest = {
    launchAsset: { url: 'https://pool.example/mobile/bundle.js' },
    assets: [{ url: 'https://pool.example/mobile/font.ttf' }],
  };
  for (const platform of ['ios', 'android']) {
    files.set(`/${platform}/manifest.json`, { read: () => Buffer.from(JSON.stringify(manifest)) });
  }
  assert.throws(() => validateExpoBuild(files, { basePath: '/mobile/' }), /Missing ios build asset/);
  files.set('/bundle.js', { read: () => Buffer.from('/* fixture */') });
  assert.throws(() => validateExpoBuild(files, { basePath: '/mobile' }), /font.ttf/);
  files.set('/font.ttf', {});
  assert.doesNotThrow(() => validateExpoBuild(files, { basePath: '/mobile', origin: 'https://pool.example' }));
  assert.throws(() => validateExpoBuild(files, { basePath: '/wrong' }), /base path/);
  assert.throws(() => validateExpoBuild(files, { basePath: '/mobile', origin: 'https://other.example' }), /origin/);
});

test('dependency assets use safe public paths and all registered image scales are checked', () => {
  const { publicAssetDirectory, assetFilenames, bundleAssetUrls, validateExpoBuild, sourceAssetFilenames } = require('../../server/build-files.cjs');
  const directory = publicAssetDirectory('./../../node_modules/.pnpm/example/assets');
  assert.match(directory, /^assets\/[a-f0-9]{64}$/);
  assert.equal(publicAssetDirectory('./../../node_modules/.pnpm/example/assets'), directory);
  assert.notEqual(publicAssetDirectory('same-folder', 'ios-content'), publicAssetDirectory('same-folder', 'android-content'));
  assert.equal(sourceAssetFilenames('back-icon', 'png', 2, 'ios')[0], 'back-icon@2x.ios.png');
  assert.equal(sourceAssetFilenames('back-icon', 'png', 2, 'android')[0], 'back-icon@2x.android.png');
  assert.ok(sourceAssetFilenames('font', 'ttf', 1, 'ios').includes('font.ttf'));
  assert.deepEqual(assetFilenames('back-icon', 'png', [1, 2, 3]), ['back-icon.png', 'back-icon@2x.png', 'back-icon@3x.png']);
  assert.throws(() => assetFilenames('../secret', 'png'), /filename/);
  const location = `https://pool.example/mobile/${directory}`;
  const bundle = `registerAsset({httpServerLocation:"${location}",scales:[1,2,3],hash:"fixture",name:"back-icon",type:"png"});`;
  assert.equal(bundleAssetUrls(bundle).length, 3);
  const files = new Map();
  const manifest = { launchAsset: { url: 'https://pool.example/mobile/bundle.js' }, assets: [] };
  for (const platform of ['ios', 'android']) files.set(`/${platform}/manifest.json`, { read: () => Buffer.from(JSON.stringify(manifest)) });
  files.set('/bundle.js', { read: () => Buffer.from(bundle) });
  assert.throws(() => validateExpoBuild(files, { basePath: '/mobile' }), /back-icon.png/);
  for (const filename of assetFilenames('back-icon', 'png', [1, 2, 3])) files.set(`/${directory}/${filename}`, {});
  assert.doesNotThrow(() => validateExpoBuild(files, { basePath: '/mobile' }));
});

test('runtime Expo outputs are included in deployment while staying out of Git', () => {
  const activeRules = filename => fs.readFileSync(path.resolve(__dirname, '../../../../', filename), 'utf8')
    .split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  assert.ok(!activeRules('.replitignore').some(line => !line.startsWith('!') && line.includes('static-build')));
  assert.ok(activeRules('.gitignore').includes('/artifacts/mobile/static-build/'));
});
