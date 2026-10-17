import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { db, pool, familyMembers, emergencyContacts, poolDevices, safetyNetActivity } from '@workspace/db';
import { eq } from 'drizzle-orm';
import { createEvidenceRun, evidenceSummary, finishEvidence, type EvidenceRun } from '../../settings/release-evidence';
import { SETTINGS_RELEASE_LOCK_KEYS, releaseLockApplicationName } from '../../settings/release-check-lock';
import { settingsTargets } from '../../settings/release-prerequisites';

const require = createRequire(__filename);
const mobileDir = resolve(__dirname, '../../..');
type Probe = { run: EvidenceRun; child: ChildProcess; exited: Promise<number | null> };

function launch(root: string, grep: string): Probe {
  const run = createEvidenceRun(root);
  const child = spawn(process.execPath, [require.resolve('@playwright/test/cli'), 'test',
    '--config', 'playwright.lock-probe.config.ts', '--grep', grep], {
    cwd: mobileDir, stdio: 'ignore', env: { ...process.env, SETTINGS_RELEASE_RUN_ID: run.runId },
  });
  const exited = new Promise<number | null>((resolveExit) => {
    child.once('error', () => resolveExit(-1));
    child.once('exit', resolveExit);
  });
  return { run, child, exited };
}

async function waitForFile(probe: Probe, filename: string) {
  const path = join(probe.run.runDir, filename);
  await expect.poll(() => existsSync(path) || probe.child.exitCode !== null ||
    probe.child.signalCode !== null || probe.child.pid === undefined, { timeout: 30_000 }).toBe(true);
  expect(existsSync(path), `Probe exited early; inspect ${probe.run.runDir}/summary.json`).toBe(true);
  return JSON.parse(readFileSync(path, 'utf8'));
}

async function exitWithin(probe: Probe, milliseconds = 20_000) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([probe.exited, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Probe did not stop after its lock session ended.')), milliseconds);
    })]);
  } finally { clearTimeout(timer); }
}

test('test-owned database session loss stops the run, cleans fixtures, and permits retry', async ({}, info) => {
  const { apiURL } = settingsTargets(); // Reject production before any mutation/fault injection.
  pool.options.connectionTimeoutMillis = 5_000;
  pool.options.query_timeout = 5_000;
  const root = String(info.config.metadata.settingsEvidenceRoot);
  const first = launch(root, 'fault probe');
  const suffix = first.run.runId.slice(-36);
  const memberId = `test-lock-member-${suffix}`;
  const contactId = `test-lock-contact-${suffix}`;
  const deviceId = `test-lock-net-${suffix}`;
  let retry: Probe | undefined;
  try {
    const ready = await waitForFile(first, 'probe-ready.json');
    expect(ready).toEqual({ runId: first.run.runId, memberId, contactId, deviceId });
    const identity = JSON.parse(readFileSync(join(first.run.runDir, 'lock-session.json'), 'utf8'));
    expect(identity.runId).toBe(first.run.runId);
    expect(identity.applicationName).toBe(releaseLockApplicationName(first.run.runId));
    expect(identity.state).toBe('held');
    expect(Number.isSafeInteger(identity.backendPid) && identity.backendPid > 0).toBe(true);
    expect((await fetch(`${apiURL}/pool/status`, { signal: AbortSignal.timeout(5_000) })).status).toBe(200);
    // Guard the fault by exact PID, random run identity, current database/user,
    // and this feature's two-key advisory lock. Never select arbitrary sessions.
    const terminated = await pool.query<{ terminated: boolean }>(`
      SELECT pg_terminate_backend(a.pid) AS terminated
      FROM pg_stat_activity a JOIN pg_locks l ON l.pid = a.pid
      WHERE a.pid = $1 AND a.application_name = $2 AND a.datname = current_database()
        AND a.usename = current_user AND a.pid <> pg_backend_pid()
        AND l.locktype = 'advisory' AND l.granted
        AND l.classid = $3::oid AND l.objid = $4::oid AND l.objsubid = 2
    `, [identity.backendPid, identity.applicationName, ...SETTINGS_RELEASE_LOCK_KEYS]);
    expect(terminated.rows).toEqual([{ terminated: true }]);
    expect(await exitWithin(first)).not.toBe(0);
    const stopped = evidenceSummary(first.run);
    expect(['interrupted', 'failed']).toContain(stopped.status);
    expect(stopped.coordination?.state).toBe('lost');
    expect(stopped.coordination?.sessionFile).toBe('lock-session.json');
    expect(existsSync(join(first.run.runDir, 'unexpected-progress.json'))).toBe(false);
    // Assert worker cleanup before the controller's emergency finally cleanup.
    expect(await db.select().from(familyMembers).where(eq(familyMembers.id, memberId))).toEqual([]);
    expect(await db.select().from(emergencyContacts).where(eq(emergencyContacts.id, contactId))).toEqual([]);
    expect(await db.select().from(poolDevices).where(eq(poolDevices.id, deviceId))).toEqual([]);
    retry = launch(root, 'fresh lock');
    expect(await exitWithin(retry, 40_000)).toBe(0);
    expect(evidenceSummary(retry.run).status).toBe('passed');
    expect(evidenceSummary(retry.run).coordination?.state).toBe('released');
    expect(evidenceSummary(first.run).coordination?.state).toBe('lost');
    expect((await fetch(`${apiURL}/pool/status`, { signal: AbortSignal.timeout(5_000) })).status).toBe(200);
  } finally {
    // If the assertion fails, stop only our children and remove only our UUID records.
    for (const probe of [first, retry]) {
      if (!probe) continue;
      if (probe.child.pid !== undefined && probe.child.exitCode === null && probe.child.signalCode === null) {
        probe.child.kill('SIGTERM');
        try { await exitWithin(probe, 10_000); }
        catch { probe.child.kill('SIGKILL'); await probe.exited; }
      }
      if (evidenceSummary(probe.run).status === 'running') finishEvidence(probe.run, 'failed', 'probe-ended');
    }
    try {
      await db.delete(familyMembers).where(eq(familyMembers.id, memberId));
      await db.delete(emergencyContacts).where(eq(emergencyContacts.id, contactId));
      await db.delete(safetyNetActivity).where(eq(safetyNetActivity.deviceId, deviceId));
      await db.delete(poolDevices).where(eq(poolDevices.id, deviceId));
    } finally { await pool.end(); }
  }
});
