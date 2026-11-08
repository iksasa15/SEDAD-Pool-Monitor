import { chromium, type FullConfig } from '@playwright/test';
import {
  checkSettingsPrerequisites, settingsTargets, type Prerequisite,
} from './release-prerequisites';
import { openEvidenceRun, updateEvidence, retainReleaseLockSession, type ReleaseLockSession } from './release-evidence';
import { acquireSettingsReleaseLock, withReleaseCheckLifetime, releaseLockApplicationName } from './release-check-lock';
import { prepareReleaseAuth, releaseToken, cleanupReleaseAuth } from './release-auth';

async function getJSON(url: string) {
  const token = await releaseToken();
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000), cache: 'no-store', redirect: 'manual',
    headers: { Authorization: `Bearer ${token}`, Origin: settingsTargets().appURL } });
  if (!response.ok) {
    // Fixed diagnostics only: never print tokens, subject, cookies or responses.
    console.error(`[settings-release] Authenticated API probe returned HTTP ${response.status}; token present: ${typeof token === 'string' && token.length > 0}.`);
  }
  if (!response.ok) throw new Error('Development service did not return a successful response.');
  return response.json();
}

function signature(rows: Array<{ id: string; updatedAt: Date | string }>) {
  return JSON.stringify(rows.map((row) => ({
    id: row.id, updatedAt: new Date(row.updatedAt).toISOString(),
  })).sort((a, b) => a.id.localeCompare(b.id)));
}

export default async function settingsReleaseSetup(config: FullConfig) {
  const targets = settingsTargets();
  const project = config.projects[0];
  const evidence = openEvidenceRun(
    String(config.metadata.settingsEvidenceRoot),
    String(config.metadata.settingsEvidenceRunId),
  );
  updateEvidence(evidence, { phase: 'preflight' });
  let database: typeof import('@workspace/db') | undefined;
  let releaseLock: (() => Promise<void>) | undefined;
  let lockSession: ReleaseLockSession | undefined;
  let lockLost = false;
  const checks: Prerequisite[] = [
    {
      name: 'Chromium browser',
      remedy: 'Use PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH for a working Chromium executable, or run pnpm --filter @workspace/mobile exec playwright install chromium and install its runtime dependencies. Replit Chromium is detected automatically.',
      async check() {
        const browser = await chromium.launch({ ...project.use.launchOptions, headless: true, timeout: 10_000 });
        await browser.close();
      },
    },
    {
      name: 'Expo development preview',
      remedy: 'Start/restart the existing artifacts/mobile: expo workflow and verify SETTINGS_TEST_APP_URL (or REPLIT_EXPO_DEV_DOMAIN). Do not create a duplicate server.',
      async check() {
        const response = await fetch(`${targets.appURL}/settings`, { signal: AbortSignal.timeout(10_000), redirect: 'manual' });
        if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) {
          throw new Error('Expo preview is not serving HTML; a private-preview redirect is not an app outage.');
        }
      },
    },
    {
      name: 'Development database/schema',
      remedy: 'Configure the workspace development database, ensure it is reachable, and apply the current schema with pnpm --filter @workspace/db run push. Required Settings tables include family_members, emergency_contacts, pool_devices, and safety_net_activity. Never use production credentials.',
      async check() {
        if (!process.env.DATABASE_URL) throw new Error('Development database is not configured.');
        database = await import('@workspace/db');
        database.pool.options.connectionTimeoutMillis = 5_000;
        database.pool.options.query_timeout = 5_000;
        await database.pool.query('SELECT 1');
        for (const table of [database.familyMembers, database.emergencyContacts, database.poolDevices]) {
          await database.db.select().from(table).limit(0);
        }
        // Read-only schema probes: even an empty table must have the required columns.
        await database.db.select().from(database.safetyNetActivity).limit(0);
      },
    },
    {
      name: 'Exclusive Settings release slot',
      remedy: 'Another Settings release check may already be running. Wait for it to finish or stop it gracefully, then rerun pnpm --filter @workspace/mobile run test:settings. If no other check is active, verify the development database connection. Do not bypass this guard or delete app records.',
      async check() {
        if (!database) throw new Error('Development database was not checked.');
        const client = await database.pool.connect();
        let handedToLock = false;
        try {
          const applicationName = releaseLockApplicationName(evidence.runId);
          await client.query("SELECT set_config('application_name', $1, false)", [applicationName]);
          const identity = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
          const session: ReleaseLockSession = { backendPid: identity.rows[0].pid, applicationName, state: 'held' };
          handedToLock = true;
          releaseLock = await acquireSettingsReleaseLock(client, () => {
            lockLost = true;
            try { retainReleaseLockSession(evidence, { ...session, state: 'lost' }); }
            catch { console.error('[settings-release] Could not persist lock-loss metadata.'); }
            console.error('[settings-release] Exclusive database session was lost. Stopping this check; verify the development database before retrying.');
            process.kill(process.pid, 'SIGINT');
          });
          lockSession = session;
          retainReleaseLockSession(evidence, session);
        } finally {
          if (!handedToLock) client.release(true);
        }
      },
    },
    {
      name: 'Approved development Owner authentication',
      remedy: 'Use a verified, explicitly approved development Owner. Private-preview URLs need browser access; the release wrapper uses the existing loopback services. No test grants or authentication bypasses are permitted.',
      async check() {
        if (!database) throw new Error('Development database was not checked.');
        await prepareReleaseAuth(database, config);
      },
    },
    {
      name: 'Development API/database match',
      remedy: 'Start/restart the existing artifacts/api-server: API Server workflow and verify SETTINGS_TEST_API_URL (or REPLIT_DEV_DOMAIN). The API and test fixtures must use the same development database and schema. Stop competing mutation tests and retry if records changed during preflight.',
      async check() {
        if (!database) throw new Error('Development database was not checked.');
        const tables = [
          ['/family-members', database.familyMembers],
          ['/emergency-contacts', database.emergencyContacts],
          ['/pool/devices', database.poolDevices],
        ] as const;
        for (const [path, table] of tables) {
          // Let the existing API finish one-time demo initialization before
          // comparing snapshots, so a newly provisioned dev DB does not fail.
          const records = await getJSON(`${targets.apiURL}${path}`);
          const rows = await database.db.select({ id: table.id, updatedAt: table.updatedAt }).from(table);
          if (!Array.isArray(records) || signature(records) !== signature(rows)) {
            throw new Error('Settings API does not match the fixture database.');
          }
        }
        for (const path of ['/alerts', '/pool/safety-net-activity']) {
          if (!Array.isArray(await getJSON(`${targets.apiURL}${path}`))) throw new Error('Expected an API list.');
        }
        for (const path of ['/pool/status', '/users/user-sara/notification-preferences']) {
          const record = await getJSON(`${targets.apiURL}${path}`);
          if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('Expected an API record.');
        }
      },
    },
  ];
  return withReleaseCheckLifetime(async () => {
    await checkSettingsPrerequisites(checks, project.outputDir);
    console.log('[settings-release] Preview, API, development database/schema, and Chromium are ready. Running the existing Settings suite.');
  }, async () => {
    let releaseFailed = false;
    try { await releaseLock?.(); }
    catch (error) { releaseFailed = true; throw error; }
    finally {
      try { await cleanupReleaseAuth(); } catch { /* failed preflight may have no test session */ }
      try {
        if (lockSession) retainReleaseLockSession(evidence, {
          ...lockSession, state: lockLost ? 'lost' : releaseFailed ? 'release-failed' : 'released',
        });
      } finally { if (database) await database.pool.end(); }
    }
  });
}
