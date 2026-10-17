// Session advisory lock namespace reserved for Settings release checks only.
// This is not a table/transaction lock and is unrelated to API seed locks.
export const SETTINGS_RELEASE_LOCK_KEYS = Object.freeze([0x53454441, 0x44535447]);
export function releaseLockApplicationName(runId: string) {
  const suffix = runId.slice(-36);
  if (!/^[a-f0-9-]{36}$/.test(suffix)) throw new Error('Invalid release-lock run identity.');
  // PostgreSQL truncates application_name at 63 bytes; the full run ID won't fit.
  return `sedad-release-${suffix}`;
}
type LockClient = {
  query: (text: string, values: number[]) => Promise<{ rows: Array<{ acquired?: boolean; released?: boolean }> }>;
  release: (destroy: boolean) => void;
  on: (event: 'error', listener: () => void) => unknown;
  removeListener: (event: 'error', listener: () => void) => unknown;
};

export async function acquireSettingsReleaseLock(client: LockClient, onLost: () => void) {
  let held = false;
  let lost = false;
  let closed = false;
  const connectionError = () => {
    if (held && !lost && !closed) { lost = true; onLost(); }
  };
  client.on('error', connectionError);
  const destroy = () => {
    client.removeListener('error', connectionError);
    client.release(true); // Never return a possibly locked session to the pool.
  };
  let acquired: boolean;
  try {
    acquired = (await client.query('SELECT pg_try_advisory_lock($1, $2) AS acquired', [...SETTINGS_RELEASE_LOCK_KEYS])).rows[0]?.acquired === true;
  } catch {
    destroy();
    throw new Error('Cannot acquire the Settings release lock. Check the development database and retry.');
  }
  if (!acquired) {
    destroy();
    throw new Error('Another Settings release check is already running. Wait for it to finish or stop it gracefully, then rerun pnpm --filter @workspace/mobile run test:settings.');
  }
  held = true;
  return async () => {
    if (closed) return;
    closed = true;
    try {
      if (!lost) {
        const result = await client.query('SELECT pg_advisory_unlock($1, $2) AS released', [...SETTINGS_RELEASE_LOCK_KEYS]);
        if (result.rows[0]?.released !== true) throw new Error('Lock was not held.');
      }
    } catch {
      throw new Error('Settings release lock teardown failed; its dedicated session is being destroyed. Check the development database before retrying.');
    } finally { destroy(); }
  };
}

/** Keep resources alive until Playwright global teardown, including on errors. */
export async function withReleaseCheckLifetime(setup: () => Promise<void>, teardown: () => Promise<void>) {
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await teardown();
  };
  try {
    await setup();
    return close;
  } catch (error) {
    try { await close(); }
    catch { console.error('[settings-release] Additional release teardown failure; check the development database before retrying.'); }
    throw error;
  }
}
