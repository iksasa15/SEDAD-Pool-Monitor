import { createRequire } from 'node:module';
import { lstat, realpath, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import guard from './guard.cjs';

const apiRequire = createRequire(new URL('../../artifacts/api-server/package.json', import.meta.url));
const hash = value => createHash('sha256').update(value).digest('hex');
function requireSafe(condition) { if (!condition) throw Error('ISOLATION_TARGET_REJECTED'); }
async function owned(path, directory) {
  const stat = await lstat(path);
  requireSafe((directory ? stat.isDirectory() : stat.isFile()) &&
    stat.uid === process.getuid() && !(stat.mode & 0o077) && await realpath(path) === path);
  if (!directory) requireSafe(stat.size > 0 && stat.size < 16384);
}
export async function readTarget(path) {
  guard.assertEnvironment();
  requireSafe(typeof path === 'string' &&
    /^\/tmp\/sedad-integration-[A-Za-z0-9_-]+\/target\.json$/.test(path));
  const root = dirname(path);
  await owned(root, true); await owned(join(root, 'socket'), true); await owned(path, false);
  let target;
  try { target = JSON.parse(await readFile(path, 'utf8')); }
  catch { throw Error('ISOLATION_TARGET_REJECTED'); }
  requireSafe(target && typeof target === 'object' &&
    Object.keys(target).sort().join(',') === 'database,host,marker,owner,port,root,token');
  requireSafe(target.root === root && target.host === join(root, 'socket') &&
    target.port === 5432 && target.database === 'sedad_integration_disposable' &&
    target.marker === 'sedad-integration-private-v1' &&
    typeof target.owner === 'string' && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(target.owner) &&
    typeof target.token === 'string' && /^[a-f0-9]{64}$/.test(target.token));
  return Object.freeze(target);
}
export function poolOptions(target, user) {
  return {
    host: target.host, port: 5432, database: target.database, user,
    password: () => '', ssl: false,
    options: '-c search_path=pg_catalog,public,pg_temp',
    connectionTimeoutMillis: 1500, statement_timeout: 2000,
    idle_in_transaction_session_timeout: 2000, max: 3,
    application_name: 'sedad-isolation-probe', fallback_application_name: 'sedad-isolation-probe',
  };
}
export async function attest(pool, target) {
  const result = await pool.query(`SELECT current_database() AS db, current_user AS actor,
    inet_server_addr() IS NULL AS unix,
    current_setting('listen_addresses') = '' AS private,
    shobj_description(oid, 'pg_database') AS marker
    FROM pg_database WHERE datname=current_database()`);
  const row = result.rows[0];
  requireSafe(row?.db === target.database && row.unix && row.private &&
    row.marker === `${target.marker}:${target.token}`);
  return row;
}

/** No application imports, migrations, fixture execution or automatic startup.
 * Only the private runner may provision the target and synthetic credentials. */
export async function startRuntime(path) {
  const target = await readTarget(path);
  const network = guard.installGuard(join(target.host, '.s.PGSQL.5432'));
  const { Pool } = apiRequire('pg');
  const pool = new Pool(poolOptions(target, 'sedad_isolation_runtime'));
  let server, closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    if (server?.listening) {
      network.revokeOwnedPort(server.address().port);
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    await pool.end();
  };
  pool.on('error', () => { void close().catch(() => {}); });
  try {
    const row = await attest(pool, target);
    requireSafe(row.actor === 'sedad_isolation_runtime');
    const role = (await pool.query(`SELECT rolsuper, rolcreatedb, rolcreaterole,
      rolreplication, rolbypassrls FROM pg_roles WHERE rolname=current_user`)).rows[0];
    requireSafe(role && Object.values(role).every(value => value === false));
    server = createServer(async (req, res) => {
      const reply = (status, data) => {
        res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(data));
      };
      try {
        if (closed) { reply(503, { code: 'ISOLATION_CLOSED' }); return; }
        const host = `127.0.0.1:${server.address().port}`;
        if (req.headers.host !== host || req.headers.origin ||
            req.headers['x-forwarded-host'] || req.headers['x-forwarded-for']) {
          reply(403, { code: 'ISOLATION_ORIGIN_DENIED' }); return;
        }
        if (req.method === 'GET' && req.url === '/isolation/health') {
          reply(200, { mode: 'SIMULATION_ONLY', storage: 'PRIVATE_DISPOSABLE',
            ruleBased: false, camera: false, hardware: false }); return;
        }
        if (req.url !== '/isolation/probes' || !['GET', 'POST'].includes(req.method)) {
          reply(404, { code: 'ISOLATION_ROUTE_NOT_FOUND' }); return;
        }
        const token = req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
        if (!token) { reply(401, { code: 'SYNTHETIC_IDENTITY_REQUIRED' }); return; }
        const actor = (await pool.query(`SELECT id, role FROM isolation_identities
          WHERE token_hash=$1 AND namespace='SIMULATION_ONLY' AND NOT revoked`, [hash(token)])).rows[0];
        if (!actor) { reply(403, { code: 'SYNTHETIC_IDENTITY_DENIED' }); return; }
        if (req.method === 'GET') {
          const rows = (await pool.query(`SELECT marker FROM isolation_probes WHERE actor_id=$1 ORDER BY id`, [actor.id])).rows;
          reply(200, { source: 'SIMULATED', probes: rows }); return;
        }
        if (actor.role !== 'synthetic-owner') { reply(403, { code: 'READ_ONLY_IDENTITY' }); return; }
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 1024) { reply(413, { code: 'PROBE_TOO_LARGE' }); return; }
          chunks.push(chunk);
        }
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {
          reply(400, { code: 'INVALID_SYNTHETIC_PROBE' }); return;
        }
        if (!body || typeof body !== 'object' || Object.keys(body).join(',') !== 'marker' ||
            body.marker !== 'synthetic-probe') {
          reply(400, { code: 'INVALID_SYNTHETIC_PROBE' }); return;
        }
        await pool.query('INSERT INTO isolation_probes(actor_id, marker) VALUES($1,$2)', [actor.id, body.marker]);
        reply(201, { source: 'SIMULATED', persisted: true });
      } catch {
        if (!res.headersSent) reply(503, { code: 'ISOLATION_UNAVAILABLE' });
        else res.destroy();
      }
    });
    server.requestTimeout = 3000; server.headersTimeout = 3000; server.timeout = 3000;
    await new Promise((resolve, reject) => {
      server.once('error', reject); server.listen({ port: 0, host: '127.0.0.1' }, resolve);
    });
    const address = server.address();
    requireSafe(address.address === '127.0.0.1');
    network.allowOwnedPort(address.port, address.address);
    return Object.freeze({ port: address.port, host: address.address, close, target, network });
  } catch (error) { await close(); throw error; }
}
