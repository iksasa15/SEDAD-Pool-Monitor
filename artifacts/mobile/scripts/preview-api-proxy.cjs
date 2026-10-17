const http = require('node:http');

const hopByHop = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade'];

function forwardedHeaders(headers) {
  const excluded = new Set([
    ...hopByHop,
    ...String(headers.connection || '').split(',').map((name) => name.trim().toLowerCase()),
  ]);
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !excluded.has(name.toLowerCase())));
}

// Development-only relay to the existing managed API Server workflow.
// The target is fixed loopback, never a URL supplied by a browser request.
function createPreviewApiProxy({ port = 8080, timeoutMs = 15_000 } = {}) {
  return (req, res, next) => {
    const pathname = (req.url || '').split('?')[0];
    if (pathname !== '/api' && !pathname.startsWith('/api/')) return next();

    const upstream = http.request({
      hostname: '127.0.0.1',
      port,
      path: req.url,
      method: req.method,
      headers: { ...forwardedHeaders(req.headers), host: `127.0.0.1:${port}` },
    }, (response) => {
      res.writeHead(response.statusCode || 502, forwardedHeaders(response.headers));
      response.on('error', () => res.destroy());
      response.pipe(res);
    });
    upstream.setTimeout(timeoutMs, () => upstream.destroy(new Error('API relay timed out')));
    upstream.on('error', () => {
      if (res.destroyed) return;
      if (res.headersSent) { res.destroy(); return; }
      res.writeHead(502, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: 'The API server is unavailable. Please retry when it is running.' }));
    });
    req.on('aborted', () => upstream.destroy());
    res.on('close', () => { if (!res.writableEnded) upstream.destroy(); });
    req.pipe(upstream);
  };
}

module.exports = { createPreviewApiProxy };
