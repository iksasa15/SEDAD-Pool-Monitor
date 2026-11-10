const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

// Dependency asset locations can contain ../../ and .pnpm. Those are source
// locations, never public output paths. Preserve filenames/scales in a flat,
// deterministic public directory instead of weakening the hidden-file policy.
function publicAssetDirectory(sourceDirectory, assetHash = '') {
  return `assets/${createHash('sha256').update(`${sourceDirectory}\0${assetHash}`).digest('hex')}`;
}

function assetFilenames(name, type, scales = [1]) {
  if (!scales.length || scales.length > 16 || scales.some(s => !Number.isFinite(s) || s <= 0 || s > 10)) {
    throw new Error('Invalid asset scales');
  }
  return scales.map(scale => {
    const filename = `${name}${scale === 1 ? '' : `@${scale}x`}.${type}`;
    if (path.basename(filename) !== filename || filename.startsWith('.') || /[\\\0]/.test(filename)) {
      throw new Error('Invalid public asset filename');
    }
    return filename;
  });
}

function bundleAssetUrls(bundle) {
  const urls = [];
  const pattern = /httpServerLocation:"([^"]+)"[^}]*hash:"([^"]+)"[^}]*name:"([^"]+)"[^}]*type:"([^"]+)"/g;
  for (const match of bundle.matchAll(pattern)) {
    const scales = JSON.parse(match[0].match(/scales:(\[[^\]]*\])/)?.[1] || '[1]');
    for (const filename of assetFilenames(match[3], match[4], scales)) {
      urls.push(`${match[1]}/${encodeURIComponent(filename)}`);
    }
  }
  return urls;
}

function sourceAssetFilenames(name, type, scale, platform) {
  assetFilenames(name, type, [scale]); // same filename/scale safety checks
  if (!['ios', 'android'].includes(platform)) throw new Error('Invalid asset platform');
  const suffix = scale === 1 ? '' : `@${scale}x`;
  return [
    `${name}@${scale}x.${platform}.${type}`, `${name}${suffix}.${platform}.${type}`,
    `${name}@${scale}x.native.${type}`, `${name}${suffix}.native.${type}`,
    `${name}${suffix}.${type}`, `${name}@${scale}x.${type}`,
  ];
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.map': 'application/json',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
};

// Only disk-discovered build files enter this catalogue. Never pass request
// strings to filesystem APIs; refuse hidden entries and symbolic links.
function indexStaticFiles(root) {
  const files = new Map();
  if (!fs.existsSync(root)) return files;
  function walk(directory, segments) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const parts = [...segments, entry.name];
      const filePath = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(filePath, parts);
      else if (entry.isFile()) {
        files.set(`/${parts.join('/')}`, {
          contentType: MIME_TYPES[path.extname(entry.name).toLowerCase()] || 'application/octet-stream',
          read() {
            const fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
            try { return fs.readFileSync(fd); }
            finally { fs.closeSync(fd); }
          },
        });
      }
    }
  }
  walk(root, []);
  return files;
}

function validateExpoBuild(files, { basePath = '', origin } = {}) {
  basePath = basePath.replace(/\/+$/, '');
  for (const platform of ['ios', 'android']) {
    const entry = files.get(`/${platform}/manifest.json`);
    if (!entry) {
      throw new Error(`Missing required ${platform} manifest in static-build. Run the production build and include static-build in the deployment image; check .replitignore.`);
    }
    const manifest = JSON.parse(entry.read().toString('utf8'));
    if (!manifest.launchAsset?.url || !Array.isArray(manifest.assets)) {
      throw new Error(`Invalid ${platform} production manifest`);
    }
    const launchUrl = new URL(manifest.launchAsset.url);
    // Metro manifests may have an empty assets list. Registered bundle assets
    // (including @2x/@3x variants) must also be present in the served catalogue.
    function checkReference(value) {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password ||
          url.origin !== (origin || launchUrl.origin) ||
          !url.pathname.startsWith(`${basePath}/`)) {
        throw new Error(`Invalid origin or base path in ${platform} manifest reference`);
      }
      const key = decodeURIComponent(url.pathname.slice(basePath.length));
      if (!files.has(key)) {
        throw new Error(`Missing ${platform} build asset: ${key}`);
      }
      return files.get(key);
    }
    const launchFile = checkReference(manifest.launchAsset.url);
    for (const asset of manifest.assets) checkReference(asset.url);
    for (const url of bundleAssetUrls(launchFile.read().toString('utf8'))) {
      checkReference(url);
    }
  }
}

module.exports = { indexStaticFiles, validateExpoBuild, publicAssetDirectory, assetFilenames, bundleAssetUrls, sourceAssetFilenames };
