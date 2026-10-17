const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createPreviewApiProxy } = require('../../scripts/preview-api-proxy.cjs');

async function serve(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: server.address().port };
}
async function close(server) {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}

test('forwards member POST bodies and real statuses; leaves non-API routes alone', async () => {
  const received = [];
  const api = await serve(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received.push({ method: req.method, path: req.url, body: JSON.parse(body) });
    res.writeHead(201, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ id: 'test-only', ...JSON.parse(body) }));
  });
  const proxy = createPreviewApiProxy({ port: api.port });
  const preview = await serve((req, res) => proxy(req, res, () => { res.writeHead(204); res.end(); }));
  try {
    const member = { name: 'Test member', email: 'test@example.test', role: 'Guest' };
    const response = await fetch(`http://127.0.0.1:${preview.port}/api/family-members`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(member),
    });
    assert.equal(response.status, 201);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { id: 'test-only', ...member });
    assert.deepEqual(received, [{ method: 'POST', path: '/api/family-members', body: member }]);
    assert.equal((await fetch(`http://127.0.0.1:${preview.port}/(tabs)/settings`)).status, 204);
    assert.equal((await fetch(`http://127.0.0.1:${preview.port}/apix`)).status, 204);
    assert.equal(received.length, 1);
  } finally { await close(preview.server); await close(api.server); }
});

test('preserves validation errors and OPTIONS CORS responses without turning them into successes', async () => {
  const api = await serve((req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST' });
      res.end();
    } else {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid member' }));
    }
  });
  const proxy = createPreviewApiProxy({ port: api.port });
  const preview = await serve((req, res) => proxy(req, res, () => res.end()));
  try {
    const url = `http://127.0.0.1:${preview.port}/api/family-members`;
    const preflight = await fetch(url, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
    const failed = await fetch(url, { method: 'POST', body: '{}' });
    assert.equal(failed.status, 400);
    assert.deepEqual(await failed.json(), { error: 'Invalid member' });
  } finally { await close(preview.server); await close(api.server); }
});

test('an unavailable API produces an explicit 502 rather than a false saved record', async () => {
  const api = await serve((_req, res) => res.end());
  await close(api.server);
  const proxy = createPreviewApiProxy({ port: api.port, timeoutMs: 100 });
  const preview = await serve((req, res) => proxy(req, res, () => res.end()));
  try {
    const response = await fetch(`http://127.0.0.1:${preview.port}/api/family-members`, { method: 'POST', body: '{}' });
    assert.equal(response.status, 502);
    assert.match((await response.json()).error, /API server is unavailable/);
  } finally { await close(preview.server); }
});
