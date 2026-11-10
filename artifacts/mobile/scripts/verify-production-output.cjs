// Read-only local serving check. Run after the production build:
// node scripts/verify-production-output.cjs https://your-published-host
// Never contacts the published backend or writes application/database records.
const assert = require('node:assert/strict');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { indexStaticFiles, validateExpoBuild, bundleAssetUrls } = require('../server/build-files.cjs');
const expoMajor = require('expo/package.json').version.split('.')[0];

async function main() {
  const basePath = (process.env.BASE_PATH || '/mobile/').replace(/\/+$/, '');
  const files = indexStaticFiles(path.resolve(__dirname, '../static-build'));
  validateExpoBuild(files, { basePath, origin: process.argv[2] });
  const reservation = net.createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const child = spawn(process.execPath, [path.resolve(__dirname, '../server/serve.js')], {
    env: { PATH: process.env.PATH, PORT: String(port), BASE_PATH: basePath },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Local production server startup timed out')), 10000);
      const fail = error => { clearTimeout(timer); reject(error); };
      child.once('error', fail);
      child.once('exit', () => fail(new Error('Local production server exited before readiness')));
      child.stdout.on('data', data => {
        if (String(data).includes('Serving static Expo build')) { clearTimeout(timer); resolve(); }
      });
      child.stderr.on('data', data => process.stderr.write(data));
    });
    const localOrigin = `http://127.0.0.1:${port}`;
    const headers = {
      'expo-platform': 'ios',
      'expo-protocol-version': '1',
      accept: 'application/expo+json,application/json',
    };
    const fetched = new Set();
    for (const platform of ['ios', 'android']) {
      headers['expo-platform'] = platform;
      for (const route of ['/', `${basePath}/`, `${basePath}/manifest`]) {
        const response = await fetch(localOrigin + route, { headers });
        assert.equal(response.status, 200, `${platform} ${route}`);
        assert.equal(response.headers.get('expo-protocol-version'), '1');
        const manifest = await response.json();
        assert.equal(manifest.extra.expoClient.sdkVersion.split('.')[0], expoMajor, 'Manifest SDK matches installed Expo');
        assert.ok(new URL(manifest.launchAsset.url).pathname.endsWith(`/_expo/static/js/${platform}/bundle.js`));
        assert.equal(manifest.extra.expoClient.hostUri, new URL(manifest.launchAsset.url).host + basePath);
        assert.equal(manifest.extra.expoGo.debuggerHost, new URL(manifest.launchAsset.url).host + basePath);
        const launchPath = decodeURIComponent(new URL(manifest.launchAsset.url).pathname.slice(basePath.length));
        const urls = [
          manifest.launchAsset.url,
          ...manifest.assets.map(asset => asset.url),
          ...bundleAssetUrls(files.get(launchPath).read().toString('utf8')),
        ];
        for (const value of urls) {
          if (fetched.has(value)) continue;
          const url = new URL(value);
          const result = await fetch(localOrigin + url.pathname + url.search, { headers });
          assert.equal(result.status, 200, url.pathname);
          const key = decodeURIComponent(url.pathname.slice(basePath.length));
          assert.equal(result.headers.get('content-type'), files.get(key).contentType);
          assert.deepEqual(Buffer.from(await result.arrayBuffer()), files.get(key).read());
          fetched.add(value);
        }
      }
    }
    const landing = await fetch(localOrigin + `${basePath}/`, {
      headers: { 'x-forwarded-host': new URL(process.argv[2] || 'https://pool.example').host },
    });
    assert.equal(landing.status, 200);
    const landingHtml = await landing.text();
    assert.match(landingHtml, new RegExp(`exps://[^"\\\\]+${basePath}`));
    assert.ok(landingHtml.includes(`Install Expo Go SDK ${expoMajor}`), 'Landing page labels the installed SDK');
    console.log(`PASS: iOS/Android manifests at root and base-path routes; ${fetched.size} unique bundles/assets served byte-for-byte from ${files.size} catalogued files. QR base path verified. No production requests or writes.`);
  } finally {
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    }
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
