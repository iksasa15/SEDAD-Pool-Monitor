const net = require('node:net');
const tls = require('node:tls');
const dns = require('node:dns');
const cp = require('node:child_process');

const allowedEnvironment = new Set([
  'PATH', 'HOME', 'LANG', 'NODE_ENV', 'BABEL_ENV', 'SEDAD_ISOLATION_TARGET',
]);
function assertEnvironment() {
  // The installed node shell wrapper adds these two non-service variables.
  const unexpected = Object.keys(process.env).filter(key => !allowedEnvironment.has(key) &&
    !(key === 'PWD' && process.env[key] === process.cwd()) &&
    !(key === 'SHLVL' && ['0', '1'].includes(process.env[key])));
  if (process.env.NODE_ENV !== 'test' ||
      unexpected.length) {
    // Names only, never values; permits diagnosis without exposing credentials.
    throw Error(`ISOLATION_ENVIRONMENT_REJECTED:${unexpected.sort().join(',')}`);
  }
}

/** Child-process-local guard. Never install this in the running application. */
function installGuard(socketPath = null) {
  const ports = new Set();
  const deny = () => { throw Error('ISOLATION_NETWORK_OR_HARDWARE_DENIED'); };
  const originalConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const options = first && typeof first === 'object' ? first
      : typeof first === 'string' ? { path: first }
      : { port: first, host: typeof args[1] === 'string' ? args[1] : 'localhost' };
    const unix = socketPath !== null && options.path === socketPath;
    const local = options.path === undefined && options.host === '127.0.0.1' &&
      ports.has(Number(options.port));
    if (!unix && !local) deny();
    return originalConnect.apply(this, args);
  };
  // No UDP, TLS, DNS, generic fetch, subprocesses or WebSocket transports.
  tls.connect = deny;
  for (const key of ['lookup', 'resolve', 'resolve4', 'resolve6', 'reverse']) dns[key] = deny;
  for (const key of ['lookup', 'resolve', 'resolve4', 'resolve6', 'reverse']) dns.promises[key] = deny;
  // Node's Server.listen calls lookup even for a numeric bind address. Supply
  // that literal locally; never invoke a resolver or accept a hostname.
  dns.lookup = (host, options, callback) => {
    if (host !== '127.0.0.1') deny();
    if (typeof options === 'function') { callback = options; options = {}; }
    if (typeof callback !== 'function') deny();
    queueMicrotask(() => options?.all
      ? callback(null, [{ address: '127.0.0.1', family: 4 }])
      : callback(null, '127.0.0.1', 4));
  };
  for (const key of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) cp[key] = deny;
  require('node:dgram').createSocket = deny;
  const fs = require('node:fs');
  const forbiddenPath = path => typeof path === 'string' &&
    /^\/(?:dev|sys)(?:\/|$)/.test(path);
  for (const key of ['open', 'openSync', 'readFile', 'readFileSync', 'writeFile', 'writeFileSync',
    'createReadStream', 'createWriteStream']) {
    const original = fs[key];
    fs[key] = function (path, ...args) {
      if (forbiddenPath(path instanceof URL ? path.pathname : path)) deny();
      return original.call(this, path, ...args);
    };
  }
  for (const key of ['open', 'readFile', 'writeFile']) {
    const original = fs.promises[key];
    fs.promises[key] = async function (path, ...args) {
      if (forbiddenPath(path instanceof URL ? path.pathname : path)) deny();
      return original.call(this, path, ...args);
    };
  }
  globalThis.fetch = async () => deny();
  globalThis.WebSocket = class { constructor() { deny(); } };
  globalThis.XMLHttpRequest = class { constructor() { deny(); } };
  globalThis.EventSource = class { constructor() { deny(); } };
  return Object.freeze({
    allowOwnedPort(port, address) {
      if (address !== '127.0.0.1' || !Number.isSafeInteger(port) || port <= 0) deny();
      ports.add(port);
    },
    revokeOwnedPort(port) { ports.delete(port); },
  });
}
module.exports = { assertEnvironment, installGuard };
