const { isIP } = require('node:net');

function productionConfig(env) {
  const raw = env.REPLIT_INTERNAL_APP_DOMAIN || env.EXPO_PUBLIC_DOMAIN;
  if (!raw) throw new Error('Production domain is missing. Development domain fallback is forbidden.');
  const url = new URL(raw.includes('://') ? raw : `https://${raw}`);
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash || isIP(url.hostname) ||
      !url.hostname.includes('.') || /(^|\.)(localhost|local|invalid|test)$/.test(url.hostname) ||
      url.hostname.endsWith('.replit.dev')) {
    throw new Error('Production must use a public HTTPS domain, never development or loopback.');
  }
  const key = env.CLERK_PUBLISHABLE_KEY;
  if (!key || !/^pk_live_[A-Za-z0-9_=+-]+$/.test(key)) {
    throw new Error('Managed production Clerk publishable configuration is required; test keys are forbidden.');
  }
  const issuerHost = Buffer.from(key.slice(8), 'base64').toString('utf8');
  if (!/^[A-Za-z0-9.-]+\$$/.test(issuerHost) || issuerHost.includes('accounts.dev') ||
      issuerHost.includes('replit.dev') || issuerHost.includes('localhost')) {
    throw new Error('Production Clerk issuer is invalid or development-only.');
  }
  if (env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY && env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY !== key) {
    throw new Error('Stale or mismatched Expo Clerk configuration. Use managed build injection.');
  }
  if (env.CLERK_PROXY_URL !== '/api/__clerk') {
    throw new Error('Managed production Clerk proxy injection is missing or unexpected.');
  }
  return { domain: url.host, publishableKey: key, proxyUrl: `${url.origin}${env.CLERK_PROXY_URL}` };
}

module.exports = { productionConfig };
