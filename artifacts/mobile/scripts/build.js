const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { productionConfig } = require('./production-config.cjs');
const { indexStaticFiles, validateExpoBuild, publicAssetDirectory, assetFilenames, sourceAssetFilenames } = require('../server/build-files.cjs');
const net = require('node:net');
const os = require('node:os');

let metroProcess = null;
let metroPort;
let productionSettings;
let buildTemp;
function stopMetro() {
  if (!metroProcess) return;
  try {
    if (process.platform !== 'win32') process.kill(-metroProcess.pid, 'SIGTERM');
    else metroProcess.kill();
  } catch { /* owned child already stopped */ }
  if (buildTemp) fs.rmSync(buildTemp, { recursive: true, force: true });
}

const projectRoot = path.resolve(__dirname, '..');

function findWorkspaceRoot(startDir) {
  let dir = startDir;
  while (dir !== path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) {
      return dir;
    }
    dir = path.dirname(dir);
  }
  throw new Error(
    'Could not find workspace root (no pnpm-workspace.yaml found)',
  );
}

const workspaceRoot = findWorkspaceRoot(projectRoot);
const basePath = (process.env.BASE_PATH || '/').replace(/\/+$/, '');

function exitWithError(message) {
  console.error(message);
  if (metroProcess) {
    stopMetro();
  }
  process.exit(1);
}

function setupSignalHandlers() {
  const cleanup = () => {
    if (metroProcess) {
      console.log('Cleaning up Metro process...');
      stopMetro();
    }
    process.exit(0);
  };

  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
  process.on('SIGHUP', cleanup);
}

function stripProtocol(domain) {
  let urlString = domain.trim();

  if (!/^https?:\/\//i.test(urlString)) {
    urlString = `https://${urlString}`;
  }

  return new URL(urlString).host;
}

function getDeploymentDomain() {
  productionSettings = productionConfig(process.env);
  return productionSettings.domain;
}

function prepareDirectories(timestamp) {
  console.log('Preparing build directories...');

  const staticBuild = path.join(projectRoot, 'static-build');
  if (fs.existsSync(staticBuild)) {
    fs.rmSync(staticBuild, { recursive: true });
  }

  const dirs = [
    path.join(staticBuild, timestamp, '_expo', 'static', 'js', 'ios'),
    path.join(staticBuild, timestamp, '_expo', 'static', 'js', 'android'),
    path.join(staticBuild, 'ios'),
    path.join(staticBuild, 'android'),
  ];

  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true });
  }

  console.log('Build:', timestamp);
}

function clearMetroCache() {
  console.log('Clearing Metro cache...');

  const cacheDirs = [
    path.join(projectRoot, '.metro-cache'),
    path.join(projectRoot, 'node_modules/.cache/metro'),
  ];

  for (const dir of cacheDirs) {
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  console.log('Cache cleared');
}

async function checkMetroHealth() {
  try {
    const response = await fetch(`http://127.0.0.1:${metroPort}/status`, {
      signal: AbortSignal.timeout(5000),
    });
    return response.ok && (await response.text()).trim() === 'packager-status:running';
  } catch {
    return false;
  }
}

function getExpoPublicReplId() {
  return process.env.REPL_ID || process.env.EXPO_PUBLIC_REPL_ID;
}

async function startMetro(expoPublicDomain, expoPublicReplId) {
  // Always own a new, isolated production Metro. Never reuse preview's server.
  metroPort = await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
  buildTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'sedad-production-build-'));

  console.log('Starting Metro...');
  console.log(`Setting EXPO_PUBLIC_DOMAIN=${expoPublicDomain}`);
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    CI: '1',
    TMPDIR: buildTemp,
    SEDAD_PRODUCTION_BUILD: '1',
    EXPO_PUBLIC_DOMAIN: expoPublicDomain,
    EXPO_PUBLIC_REPL_ID: expoPublicReplId,
    EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: productionSettings.publishableKey,
    EXPO_PUBLIC_CLERK_PROXY_URL: productionSettings.proxyUrl,
  };

  if (expoPublicReplId) {
    console.log(`Setting EXPO_PUBLIC_REPL_ID=${expoPublicReplId}`);
  }

  metroProcess = spawn(
    'pnpm',
    ['exec', 'expo', 'start', '--no-dev', '--minify', '--localhost', '--port', String(metroPort)],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      cwd: projectRoot,
      env,
    },
  );

  if (metroProcess.stdout) {
    metroProcess.stdout.on('data', (data) => {
      const output = data.toString().trim();
      if (output) console.log(`[Metro] ${output}`);
    });
  }
  if (metroProcess.stderr) {
    metroProcess.stderr.on('data', (data) => {
      const output = data.toString().trim();
      if (output) console.error(`[Metro Error] ${output}`);
    });
  }

  for (let i = 0; i < 60; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    if (metroProcess.exitCode !== null) throw new Error('Owned production Metro exited; refusing to use another server.');

    const healthy = await checkMetroHealth();
    if (healthy) {
      console.log('Metro ready');
      return;
    }
  }

  throw new Error('Owned production Metro timed out.');
}

async function downloadFile(url, outputPath) {
  const controller = new AbortController();
  const fiveMinMS = 5 * 60 * 1_000;
  const timeoutId = setTimeout(() => controller.abort(), fiveMinMS);

  try {
    console.log(`Downloading: ${url}`);
    const response = await fetch(url, { signal: controller.signal });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const file = fs.createWriteStream(outputPath);
    await pipeline(Readable.fromWeb(response.body), file);

    const fileSize = fs.statSync(outputPath).size;

    if (fileSize === 0) {
      fs.unlinkSync(outputPath);
      throw new Error('Downloaded file is empty');
    }
  } catch (error) {
    if (fs.existsSync(outputPath)) {
      fs.unlinkSync(outputPath);
    }

    if (error.name === 'AbortError') {
      throw new Error(`Download timeout after 5m: ${url}`);
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function downloadBundle(platform, timestamp) {
  const entryPath = path.resolve(
    projectRoot,
    'node_modules',
    'expo-router',
    'entry',
  );
  const bundlePath = path.relative(workspaceRoot, entryPath);
  const url = new URL(`http://127.0.0.1:${metroPort}/${bundlePath}.bundle`);
  url.searchParams.set('platform', platform);
  url.searchParams.set('dev', 'false');
  url.searchParams.set('hot', 'false');
  url.searchParams.set('lazy', 'false');
  url.searchParams.set('minify', 'true');

  const output = path.join(
    'static-build',
    timestamp,
    '_expo',
    'static',
    'js',
    platform,
    'bundle.js',
  );

  console.log(`Fetching ${platform} bundle...`);
  await downloadFile(url.toString(), output);
  console.log(`${platform} bundle ready`);
}

async function downloadManifest(platform) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 300_000);

  try {
    console.log(`Fetching ${platform} manifest...`);
    const response = await fetch(`http://127.0.0.1:${metroPort}/manifest`, {
      headers: { 'expo-platform': platform },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const manifest = await response.json();
    console.log(`${platform} manifest ready`);
    return manifest;
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new Error(
        `Manifest download timeout after 5m for platform: ${platform}`,
      );
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function downloadBundlesAndManifests(timestamp) {
  console.log('Downloading bundles and manifests...');
  console.log('This may take several minutes for production builds...');

  try {
    // Bundles are sequential — Metro can't handle both platforms simultaneously
    // without stalling. Manifests are cheap and run in parallel after.
    await downloadBundle('ios', timestamp);
    await downloadBundle('android', timestamp);

    const [iosManifest, androidManifest] = await Promise.all([
      downloadManifest('ios'),
      downloadManifest('android'),
    ]);

    console.log('All downloads completed successfully');
    return { ios: iosManifest, android: androidManifest };
  } catch (error) {
    exitWithError(`Download failed: ${error.message}`);
  }
}

function extractAssets(timestamp) {
  const staticBuild = path.join(projectRoot, 'static-build');
  const bundles = {
    ios: fs.readFileSync(
      path.join(
        staticBuild,
        timestamp,
        '_expo',
        'static',
        'js',
        'ios',
        'bundle.js',
      ),
      'utf-8',
    ),
    android: fs.readFileSync(
      path.join(
        staticBuild,
        timestamp,
        '_expo',
        'static',
        'js',
        'android',
        'bundle.js',
      ),
      'utf-8',
    ),
  };

  const assetsMap = new Map();
  const assetPattern =
    /httpServerLocation:"([^"]+)"[^}]*hash:"([^"]+)"[^}]*name:"([^"]+)"[^}]*type:"([^"]+)"/g;

  const extractFromBundle = (bundle, platform) => {
    for (const match of bundle.matchAll(assetPattern)) {
      const originalPath = match[1];
      const filename = match[3] + '.' + match[4];

      const tempUrl = new URL(`http://127.0.0.1:${metroPort}${originalPath}`);
      const unstablePath = tempUrl.searchParams.get('unstable_path');

      if (!unstablePath) {
        throw new Error(`Asset missing unstable_path: ${originalPath}`);
      }

      const decodedPath = decodeURIComponent(unstablePath);
      const key = `${path.posix.join(decodedPath, filename)}:${match[2]}`;
      const scales = JSON.parse(match[0].match(/scales:(\[[^\]]*\])/)?.[1] || '[1]');

      if (!assetsMap.has(key)) {
        const asset = {
          url: path.posix.join('/', decodedPath, filename),
          originalPath: originalPath,
          filename: filename,
          name: match[3],
          type: match[4],
          scales,
          relativePath: publicAssetDirectory(decodedPath, match[2]),
          filenames: assetFilenames(match[3], match[4], scales),
          hash: match[2],
          platforms: new Set(),
        };

        assetsMap.set(key, asset);
      }
      assetsMap.get(key).platforms.add(platform);
    }
  };

  extractFromBundle(bundles.ios, 'ios');
  extractFromBundle(bundles.android, 'android');

  return Array.from(assetsMap.values());
}

async function downloadAssets(assets, timestamp) {
  if (assets.length === 0) {
    return 0;
  }

  console.log('Copying assets...');
  let successCount = 0;
  const failures = [];

  const downloadPromises = assets.map(async (asset) => {
    const tempUrl = new URL(`http://127.0.0.1:${metroPort}${asset.originalPath}`);
    const unstablePath = tempUrl.searchParams.get('unstable_path');

    if (!unstablePath) {
      throw new Error(`Asset missing unstable_path: ${asset.originalPath}`);
    }

    const decodedPath = decodeURIComponent(unstablePath);

    const outputDir = path.join(
      projectRoot,
      'static-build',
      timestamp,
      '_expo',
      'static',
      'js',
      asset.relativePath,
    );
    fs.mkdirSync(outputDir, { recursive: true });
    try {
      for (const [index, filename] of asset.filenames.entries()) {
        const sourceNames = [...asset.platforms].flatMap(platform =>
          sourceAssetFilenames(asset.name, asset.type, asset.scales[index], platform));
        const candidates = sourceNames.flatMap(sourceName => [
          path.join(projectRoot, decodedPath, sourceName),
          path.join(workspaceRoot, decodedPath, sourceName),
        ]);
        const found = candidates.find((p) => fs.existsSync(p));
        if (!found) throw new Error(`Asset not found on disk: ${filename}`);
        fs.copyFileSync(found, path.join(outputDir, filename));
      }
      successCount++;
    } catch (error) {
      failures.push({
        filename: asset.filename,
        error: error.message,
        url: asset.originalPath,
      });
    }
  });

  await Promise.all(downloadPromises);

  if (failures.length > 0) {
    const errorMsg =
      `Failed to download ${failures.length} asset(s):\n` +
      failures
        .map((f) => `  - ${f.filename}: ${f.error} (${f.url})`)
        .join('\n');
    exitWithError(errorMsg);
  }

  console.log(`Copied ${successCount} assets`);
  return successCount;
}

function updateBundleUrls(timestamp, baseUrl) {
  const updateForPlatform = (platform) => {
    const bundlePath = path.join(
      projectRoot,
      'static-build',
      timestamp,
      '_expo',
      'static',
      'js',
      platform,
      'bundle.js',
    );
    let bundle = fs.readFileSync(bundlePath, 'utf-8');

    bundle = bundle.replace(
      /httpServerLocation:"(\/[^"]+)"([^}]*hash:"([^"]+)")/g,
      (_match, capturedPath, followingMetadata, assetHash) => {
        const tempUrl = new URL(`http://127.0.0.1:${metroPort}${capturedPath}`);
        const unstablePath = tempUrl.searchParams.get('unstable_path');

        if (!unstablePath) {
          throw new Error(
            `Asset missing unstable_path in bundle: ${capturedPath}`,
          );
        }

        const decodedPath = decodeURIComponent(unstablePath);
        return `httpServerLocation:"${baseUrl}${basePath}/${timestamp}/_expo/static/js/${publicAssetDirectory(decodedPath, assetHash)}"${followingMetadata}`;
      },
    );

    fs.writeFileSync(bundlePath, bundle);
  };

  updateForPlatform('ios');
  updateForPlatform('android');
  console.log('Updated bundle URLs');
}

function updateManifests(manifests, timestamp, baseUrl, assetsByHash) {
  const updateForPlatform = (platform, manifest) => {
    if (!manifest.launchAsset || !manifest.extra) {
      exitWithError(`Malformed manifest for ${platform}`);
    }

    manifest.launchAsset.url = `${baseUrl}${basePath}/${timestamp}/_expo/static/js/${platform}/bundle.js`;
    manifest.launchAsset.key = `bundle-${timestamp}`;
    manifest.createdAt = new Date(
      Number(timestamp.split('-')[0]),
    ).toISOString();
    manifest.extra.expoClient.hostUri =
      new URL(baseUrl).host + basePath;
    manifest.extra.expoGo.debuggerHost =
      new URL(baseUrl).host + basePath;
    manifest.extra.expoGo.packagerOpts.dev = false;

    if (manifest.assets && manifest.assets.length > 0) {
      manifest.assets.forEach((asset) => {
        if (!asset.url) return;

        const hash = asset.hash;
        if (!hash) return;

        const assetInfo = assetsByHash.get(hash);
        if (!assetInfo) return;

        asset.url = `${baseUrl}${basePath}/${timestamp}/_expo/static/js/${assetInfo.relativePath}/${assetInfo.filename}`;
      });
    }

    fs.writeFileSync(
      path.join(projectRoot, 'static-build', platform, 'manifest.json'),
      JSON.stringify(manifest, null, 2),
    );
  };

  updateForPlatform('ios', manifests.ios);
  updateForPlatform('android', manifests.android);
  console.log('Manifests updated');
}

async function main() {
  console.log('Building static Expo Go deployment...');

  setupSignalHandlers();

  const domain = getDeploymentDomain();
  const expoPublicReplId = getExpoPublicReplId();
  const baseUrl = `https://${domain}`;
  const timestamp = `${Date.now()}-${process.pid}`;

  prepareDirectories(timestamp);
  // Do not delete preview caches or .expo state.

  await startMetro(domain, expoPublicReplId);

  const downloadTimeout = 600000;
  const downloadPromise = downloadBundlesAndManifests(timestamp);
  const timeoutPromise = new Promise((_, reject) => {
    setTimeout(() => {
      reject(
        new Error(
          `Overall download timeout after ${downloadTimeout / 1000} seconds. ` +
            'Metro may be struggling to generate bundles. Check Metro logs above.',
        ),
      );
    }, downloadTimeout);
  });

  const manifests = await Promise.race([downloadPromise, timeoutPromise]);

  console.log('Processing assets...');
  const assets = extractAssets(timestamp);
  console.log('Found', assets.length, 'unique asset(s)');

  const assetsByHash = new Map();
  for (const asset of assets) {
    assetsByHash.set(asset.hash, {
      relativePath: asset.relativePath,
      filename: asset.filenames[0],
    });
  }

  const assetCount = await downloadAssets(assets, timestamp);

  if (assetCount > 0) {
    updateBundleUrls(timestamp, baseUrl);
  }

  console.log('Updating manifests and creating landing page...');
  updateManifests(manifests, timestamp, baseUrl, assetsByHash);
  const files = indexStaticFiles(path.join(projectRoot, 'static-build'));
  validateExpoBuild(files, { basePath, origin: baseUrl });
  console.log(`Verified production output: ${files.size} files, both manifests and all referenced assets`);

  console.log('Build complete! Deploy to:', baseUrl);

  if (metroProcess) {
    stopMetro();
  }
  process.exit(0);
}

main().catch((error) => {
  console.error('Build failed:', error.message);
  if (metroProcess) {
    stopMetro();
  }
  process.exit(1);
});
