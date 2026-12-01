import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { readFile, chmod, writeFile, unlink, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { request } from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import dns from 'node:dns';
import cp from 'node:child_process';
import { readTarget, attest, poolOptions, startRuntime } from './runtime.mjs';

const require = createRequire(new URL('../../artifacts/api-server/package.json', import.meta.url));
const { Pool } = require('pg');
const targetPath = process.env.SEDAD_ISOLATION_TARGET;
const target = await readTarget(targetPath);
const owner = new Pool(poolOptions(target, target.owner));
let runtime;
const tokens = { owner: randomBytes(32).toString('hex'), member: randomBytes(32).toString('hex') };
const digest = value => createHash('sha256').update(value).digest('hex');
function call(path, { token, body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: runtime.port, path,
      method: body === undefined ? 'GET' : 'POST', agent: false,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    }, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
    });
    req.setTimeout(4000, () => req.destroy(Error('OWNED_HTTP_TIMEOUT')));
    req.on('error', reject); req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
try {
  await attest(owner, target);
  await owner.query(await readFile(new URL('./fixture.sql', import.meta.url), 'utf8'));
  for (const role of ['owner', 'member']) {
    await owner.query(`INSERT INTO isolation_identities(id,role,namespace,token_hash)
      VALUES($1,$1,'SIMULATION_ONLY',$2)`, [`synthetic-${role}`, digest(tokens[role])]);
  }
  runtime = await startRuntime(targetPath);
  const writer = new Pool(poolOptions(target, 'sedad_isolation_runtime'));
  try {
    await test('API binds only an ephemeral numeric loopback address; all features disabled', async () => {
      assert.equal(runtime.host, '127.0.0.1'); assert.ok(runtime.port > 0);
      const res = await call('/isolation/health');
      assert.deepEqual(res.body, { mode: 'SIMULATION_ONLY', storage: 'PRIVATE_DISPOSABLE',
        ruleBased: false, camera: false, hardware: false });
    });
    await test('synthetic identity required; real-looking Clerk tokens never authenticate', async () => {
      assert.equal((await call('/isolation/probes')).status, 401);
      assert.equal((await call('/isolation/probes', { token: 'not-a-clerk-session' })).status, 401);
      assert.equal((await call('/isolation/probes', { token: 'f'.repeat(64) })).status, 403);
    });
    await test('synthetic probe persists through actual HTTP and private PostgreSQL', async () => {
      const res = await call('/isolation/probes', { token: tokens.owner, body: { marker: 'synthetic-probe' } });
      assert.equal(res.status, 201);
      assert.deepEqual((await call('/isolation/probes', { token: tokens.owner })).body.probes, [{ marker: 'synthetic-probe' }]);
      assert.equal((await owner.query('SELECT count(*)::int AS n FROM isolation_probes')).rows[0].n, 1);
    });
    await test('member cannot write or read another synthetic actor’s probes', async () => {
      assert.equal((await call('/isolation/probes', { token: tokens.member, body: { marker: 'synthetic-probe' } })).status, 403);
      assert.deepEqual((await call('/isolation/probes', { token: tokens.member })).body.probes, []);
    });
    await test('client actor, role, namespace and arbitrary probe payloads are rejected', async () => {
      for (const extra of [{ actor_id: 'synthetic-member' }, { role: 'Owner' }, { namespace: 'production' }]) {
        assert.equal((await call('/isolation/probes', { token: tokens.owner,
          body: { marker: 'synthetic-probe', ...extra } })).status, 400);
      }
    });
    await test('revocation is read from current synthetic identity storage', async () => {
      await owner.query("UPDATE isolation_identities SET revoked=true WHERE id='synthetic-member'");
      assert.equal((await call('/isolation/probes', { token: tokens.member })).status, 403);
    });
    await test('camera, Rule-Based, motor, telemetry and production API paths do not exist', async () => {
      for (const path of ['/api/pool/status', '/api/pool/esp32-telemetry', '/api/pool/safety-net/commands',
        '/api/pool/rule-observations', '/camera', '/uart', '/ble']) {
        assert.equal((await call(path, { token: tokens.owner, body: {} })).status, 404);
      }
    });
    await test('browser origins and proxy routing headers fail closed', async () => {
      for (const headers of [{ Origin: 'https://example.invalid' }, { Host: 'example.invalid' },
        { 'X-Forwarded-Host': 'example.invalid' }, { 'X-Forwarded-For': '127.0.0.1' }]) {
        assert.equal((await call('/isolation/health', { headers })).status, 403);
      }
    });
    await test('restricted runtime role cannot alter schema, delete probes or approve identities', async () => {
      for (const sql of ['CREATE TABLE public.bypass(id int)', 'DELETE FROM isolation_probes',
        'TRUNCATE isolation_probes', 'UPDATE isolation_identities SET revoked=false',
        'SET ROLE ' + target.owner, 'ALTER TABLE isolation_probes DISABLE TRIGGER ALL',
        'CREATE TEMP TABLE bypass(id int)']) {
        await assert.rejects(writer.query(sql), error => error.code === '42501');
      }
    });
    await test('transactions really roll back private fixture writes', async () => {
      const client = await writer.connect();
      try {
        await client.query('BEGIN');
        await client.query("INSERT INTO isolation_probes(actor_id,marker) VALUES('synthetic-owner','synthetic-probe')");
        await client.query('ROLLBACK');
      } finally { client.release(); }
      assert.equal((await owner.query('SELECT count(*)::int AS n FROM isolation_probes')).rows[0].n, 1);
    });
    await test('network, TLS, UDP, DNS and subprocess escapes are blocked before dispatch', async () => {
      for (const fn of [() => net.connect(443, 'example.invalid'), () => net.connect(5432, '127.0.0.1'),
        () => net.connect('/tmp/not-the-owned-pg-socket'), () => tls.connect(443, 'example.invalid'),
        () => dns.lookup('example.invalid', () => {}), () => cp.spawn('echo', ['forbidden']),
        () => require('node:dgram').createSocket('udp4'), () => new WebSocket('wss://example.invalid')]) {
        assert.throws(fn, /ISOLATION_NETWORK_OR_HARDWARE_DENIED/);
      }
      await assert.rejects(fetch('https://example.invalid'), /ISOLATION_NETWORK_OR_HARDWARE_DENIED/);
    });
    await test('foreign database attestation cannot be accepted as this fixture', async () => {
      await assert.rejects(attest(writer, { ...target, token: '0'.repeat(64) }), /ISOLATION_TARGET_REJECTED/);
    });
    await test('unsafe target paths, target URL fields and non-private permissions are rejected', async () => {
      for (const value of [undefined, 'postgres://example.invalid/db', '/tmp/target.json']) {
        await assert.rejects(readTarget(value), /ISOLATION_TARGET_REJECTED/);
      }
      const original = await readFile(targetPath, 'utf8');
      try {
        await chmod(targetPath, 0o644);
        await assert.rejects(readTarget(targetPath), /ISOLATION_TARGET_REJECTED/);
        await chmod(targetPath, 0o600);
        await writeFile(targetPath, JSON.stringify({ ...target, host: 'example.invalid' }));
        await assert.rejects(readTarget(targetPath), /ISOLATION_TARGET_REJECTED/);
        await writeFile(targetPath, JSON.stringify({ ...target, DATABASE_URL: 'postgres://example.invalid/db' }));
        await assert.rejects(readTarget(targetPath), /ISOLATION_TARGET_REJECTED/);
      } finally { await writeFile(targetPath, original, { mode: 0o600 }); await chmod(targetPath, 0o600); }
      const copy = join(dirname(targetPath), 'original.json');
      await writeFile(copy, original, { mode: 0o600 });
      try {
        await unlink(targetPath); await symlink(copy, targetPath);
        await assert.rejects(readTarget(targetPath), /ISOLATION_TARGET_REJECTED/);
      } finally { await unlink(targetPath); await writeFile(targetPath, original, { mode: 0o600 }); }
    });
  } finally { await writer.end(); }
} finally { await runtime?.close(); await owner.end(); }
