// Publishing-equivalent verification, not a publisher.
// No workspace CLI login, credentials file, development session or API/database
// secret is inherited. EXPO_TOKEN is read by Expo CLI through its supported
// environment authentication; it is never printed or placed in a command line.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { productionConfig } = require('./production-config.cjs');
const { indexStaticFiles } = require('../server/build-files.cjs');

const projectRoot = path.resolve(__dirname, '..');
const forwarded = [
  'PATH', 'EXPO_TOKEN', 'BASE_PATH', 'REPLIT_INTERNAL_APP_DOMAIN',
  'EXPO_PUBLIC_DOMAIN', 'EXPO_PUBLIC_REPL_ID', 'REPL_ID',
  'CLERK_PUBLISHABLE_KEY', 'EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY', 'CLERK_PROXY_URL',
];

function cleanEnvironment(source, home) {
  const env = {
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, 'config'),
    XDG_CACHE_HOME: path.join(home, 'cache'),
    TMPDIR: home,
    CI: '1',
    NODE_ENV: 'production',
    SEDAD_PRODUCTION_BUILD: '1',
    EXPO_NO_DOTENV: '1',
  };
  for (const key of forwarded) if (source[key]) env[key] = source[key];
  return env;
}

function verifyAccount(manifest, username) {
  if (manifest.extra?.expoGo?.username !== username) {
    throw new Error('Generated manifest identity differs from the authenticated Expo CLI. Do not insert a username manually.');
  }
  const expectedSdk = require('expo/package.json').version.split('.')[0];
  if (manifest.extra?.expoClient?.sdkVersion?.split('.')[0] !== expectedSdk) {
    throw new Error('Generated manifest SDK does not match installed Expo.');
  }
}

function checkOutputCredentials(files, token) {
  if (!token) return;
  const needle = Buffer.from(token);
  for (const file of files) {
    if (file.read().includes(needle)) {
      throw new Error('A credential was found in generated output. Stop; do not publish this build.');
    }
  }
}

function run(command, args, env, timeout) {
  const result = spawnSync(command, args, {
    cwd: projectRoot, env, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'], timeout, maxBuffer: 8 * 1024 * 1024,
    killSignal: 'SIGTERM',
  });
  // Never forward arbitrary CLI/build logs: errors can contain sensitive
  // network diagnostics. Only report the phase and success/failure below.
  return result;
}

function main() {
  const doBuild = process.argv.includes('--build');
  const fixture = process.argv.includes('--fixture-config');
  if (fixture && !doBuild) throw new Error('--fixture-config requires --build.');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sedad-clean-publishing-'));
  try {
    const env = cleanEnvironment(process.env, home);
    const identity = run('pnpm', ['exec', 'expo', 'whoami'], env, 45000);
    if (identity.error || identity.status !== 0) {
      throw new Error('Clean Expo CLI authentication failed. Configure EXPO_TOKEN securely for the build; workspace login files are deliberately excluded. No build or publication was run.');
    }
    const username = identity.stdout.trim();
    if (!/^[a-zA-Z0-9_.-]+$/.test(username) || /^(?:anonymous|robot)$/i.test(username)) {
      throw new Error('Expo CLI did not return a usable personal account identity. No build or publication was run.');
    }
    console.log('PASS: Expo CLI resolves a personal account with an empty HOME and restricted environment.');
    console.log(`Verified public Expo account: ${username}`);
    if (!doBuild) return;

    if (fixture) {
      // Public, synthetic Clerk configuration for packaging verification only.
      // It is not a production authentication test or a deployable release.
      env.REPLIT_INTERNAL_APP_DOMAIN = 'pool.sedad-build-check.example.org';
      env.EXPO_PUBLIC_DOMAIN = env.REPLIT_INTERNAL_APP_DOMAIN;
      env.BASE_PATH = '/mobile/';
      env.CLERK_PUBLISHABLE_KEY = 'pk_live_' + Buffer.from('clerk.sedad-build-check.example.org$').toString('base64');
      env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY = env.CLERK_PUBLISHABLE_KEY;
      env.CLERK_PROXY_URL = '/api/__clerk';
    }
    const config = productionConfig(env);
    const built = run(process.execPath, ['scripts/build.js'], env, 360000);
    if (built.error || built.status !== 0) {
      throw new Error('Clean production build failed; CLI output withheld to avoid exposing credentials. No publication was run.');
    }
    for (const platform of ['ios', 'android']) {
      verifyAccount(JSON.parse(fs.readFileSync(
        path.join(projectRoot, 'static-build', platform, 'manifest.json'), 'utf8',
      )), username);
    }
    checkOutputCredentials(
      indexStaticFiles(path.join(projectRoot, 'static-build')).values(), env.EXPO_TOKEN,
    );
    const served = run(process.execPath, [
      'scripts/verify-production-output.cjs', `https://${config.domain}`,
    ], env, 60000);
    if (served.error || served.status !== 0) {
      throw new Error('Clean build HTTP manifest/asset verification failed. No publication was run.');
    }
    console.log('PASS: clean iOS/Android production build, CLI-generated account metadata, and HTTP manifest/asset verification.');
    if (fixture) console.log('Fixture output only: do not deploy it. Rebuild with managed production Clerk configuration before an authorized publication.');
    console.log('No publication, application API requests, or database writes were performed.');
  } finally {
    // Even if a CLI version writes login/config state, it stays outside source
    // and runtime output and is removed with this isolated temporary home.
    fs.rmSync(home, { recursive: true, force: true });
  }
}

module.exports = { cleanEnvironment, verifyAccount, checkOutputCredentials };
if (require.main === module) {
  try { main(); } catch (error) {
    // Only our fixed diagnostics are printed; never raw child stderr.
    console.error(error.message);
    process.exitCode = 1;
  }
}
