/**
 * Clerk Frontend API proxy. Keep before body parsers.
 * Manage login providers through the workspace Auth pane.
 */
import type { IncomingHttpHeaders } from 'http';
import type { RequestHandler } from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';

const CLERK_FAPI = 'https://frontend-api.clerk.dev';
export const CLERK_PROXY_PATH = '/api/__clerk';
export const CLERK_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
export const CLERK_MAX_REQUEST_BYTES = 1024 * 1024;

export function getClerkProxyHost(req: { headers: IncomingHttpHeaders }): string | undefined {
  const forwarded = req.headers['x-forwarded-host'];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  const firstHop = raw?.split(',')[0]?.trim();
  return firstHop || req.headers.host?.trim() || undefined;
}

export function clerkProxyMiddleware(): RequestHandler {
  if (process.env.NODE_ENV !== 'production') return (_req, _res, next) => next();
  const secretKey = process.env.CLERK_SECRET_KEY;
  if (!secretKey) return (_req, _res, next) => next();
  return boundedClerkProxy(CLERK_FAPI, secretKey);
}

/** Fixed upstream in production; explicit target injection is for offline tests. */
export function boundedClerkProxy(target: string, secretKey: string,
  bounds: { timeoutMs?: number; responseBytes?: number } = {}): RequestHandler {
  const timeoutMs = bounds.timeoutMs ?? 15_000;
  const responseBytes = bounds.responseBytes ?? CLERK_MAX_RESPONSE_BYTES;
  const upstreamAbort = new WeakMap<object, () => void>();
  const proxy = createProxyMiddleware({
    target,
    changeOrigin: true,
    selfHandleResponse: true,
    proxyTimeout: timeoutMs,
    timeout: timeoutMs + 5_000,
    pathRewrite: (path: string) => path.replace(new RegExp(`^${CLERK_PROXY_PATH}`), ''),
    on: {
      proxyReq: (proxyReq, req) => {
        upstreamAbort.set(req, () => proxyReq.destroy());
        const protocol = req.headers['x-forwarded-proto'] || 'https';
        const host = getClerkProxyHost(req) || '';
        proxyReq.setHeader('Clerk-Proxy-Url', `${protocol}://${host}${CLERK_PROXY_PATH}`);
        proxyReq.setHeader('Clerk-Secret-Key', secretKey);
        const xff = req.headers['x-forwarded-for'];
        const clientIp = (Array.isArray(xff) ? xff[0] : xff)?.split(',')[0]?.trim()
          || req.socket?.remoteAddress || '';
        if (clientIp) proxyReq.setHeader('X-Forwarded-For', clientIp);
        let size = 0;
        req.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > CLERK_MAX_REQUEST_BYTES) proxyReq.destroy(new Error('Proxy request limit'));
        });
        if (Number(req.headers['content-length'] ?? 0) > CLERK_MAX_REQUEST_BYTES) {
          proxyReq.destroy(new Error('Proxy request limit'));
        }
      },
      proxyRes: (proxyRes, req, res) => {
        const headers = { ...proxyRes.headers };
        delete headers['transfer-encoding'];
        delete headers['connection'];
        delete headers['keep-alive'];
        const status = proxyRes.statusCode ?? 502;
        if (status < 200 || status === 204) delete headers['content-length'];
        const bodyless = req.method === 'HEAD' || status < 200 || status === 204 || status === 304;
        if (bodyless) {
          res.writeHead(status, headers);
          proxyRes.on('error', () => res.destroy());
          proxyRes.pipe(res);
          return;
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        let failed = false;
        const fail = () => {
          if (failed) return;
          failed = true;
          if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json', 'cache-control': 'no-store' });
          res.end(JSON.stringify({ error: 'Authentication upstream response unavailable.' }));
          proxyRes.destroy();
        };
        if (Number(headers['content-length'] ?? 0) > responseBytes) { fail(); return; }
        proxyRes.setTimeout(timeoutMs, fail);
        proxyRes.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > responseBytes) fail();
          else if (!failed) chunks.push(chunk);
        });
        proxyRes.on('end', () => {
          if (failed) return;
          const body = Buffer.concat(chunks);
          headers['content-length'] = String(body.length);
          res.writeHead(status, headers);
          res.end(body);
        });
        proxyRes.on('error', () => {
          if (!res.headersSent) res.writeHead(502, { 'content-length': '0' });
          res.end();
        });
      },
      error: (_error, _req, res) => {
        if ('writeHead' in res) {
          if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json', 'cache-control': 'no-store' });
          res.end(JSON.stringify({ error: 'Authentication service is unavailable. Please retry.' }));
        }
      },
    },
  }) as RequestHandler;
  return (req, res, next) => {
    if (Number(req.headers['content-length'] ?? 0) > CLERK_MAX_REQUEST_BYTES) {
      res.status(413).json({ error: 'Authentication request is too large.' }); return;
    }
    const deadline = setTimeout(() => {
      const abort = upstreamAbort.get(req);
      if (!res.headersSent) res.status(502).json({ error: 'Authentication service unavailable. Please retry.' });
      else res.destroy();
      abort?.();
    }, timeoutMs);
    deadline.unref();
    const cleanup = () => { clearTimeout(deadline); upstreamAbort.delete(req); };
    res.once('finish', cleanup);
    res.once('close', () => { upstreamAbort.get(req)?.(); cleanup(); });
    proxy(req, res, next);
  };
}
