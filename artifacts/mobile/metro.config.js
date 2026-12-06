const { getDefaultConfig } = require('expo/metro-config');
const { createPreviewApiProxy } = require('./scripts/preview-api-proxy.cjs');

const config = getDefaultConfig(__dirname);
const enhance = config.server?.enhanceMiddleware;
config.server = {
  ...config.server,
  enhanceMiddleware(middleware, server) {
    const downstream = enhance ? enhance(middleware, server) : middleware;
    const proxy = process.env.SEDAD_PRODUCTION_BUILD === '1'
      ? (_req, _res, next) => next()
      : createPreviewApiProxy({ port: Number(process.env.SEDAD_DEV_API_PORT) || 8080 });
    return (req, res, next) => proxy(req, res, () => downstream(req, res, next));
  },
};

module.exports = config;
