import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { mkdirSync, writeFileSync, chmodSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { chromium, type FullConfig, type Browser, type Page } from '@playwright/test';
import { settingsTargets, settingsBrowserPath } from './release-prerequisites';

const requireAPI = createRequire(resolve(__dirname, '../../../api-server/package.json'));
const { clerkClient } = requireAPI('@clerk/express');
export const authDir = resolve(__dirname, '../../../../generated-artifacts/settings-tests/auth');
export const statePath = resolve(authDir, 'state.json');
const sessionPath = resolve(authDir, 'session.json');
let authBrowser: Browser | undefined;
let authPage: Page | undefined;
let refreshTimer: ReturnType<typeof setInterval> | undefined;
let refreshing = false;
const tokenPath = resolve(authDir, 'session-token');
async function refreshBrowserToken() {
  if (!authPage || refreshing) return;
  refreshing = true;
  try {
    const token = await authPage.evaluate(async () => {
      const token = await (window as any).Clerk.session.getToken({skipCache:true});
      if (!token) throw new Error('Release session token unavailable.');
      return token as string;
    });
    writeFileSync(`${tokenPath}.tmp`, token, {mode:0o600});
    renameSync(`${tokenPath}.tmp`, tokenPath);
  } finally { refreshing = false; }
}

export async function prepareReleaseAuth(database: typeof import('@workspace/db'), config: FullConfig) {
  if (process.env.NODE_ENV === 'production' || !process.env.CLERK_SECRET_KEY?.startsWith('sk_test_')) {
    throw new Error('Settings login requires the managed development Clerk instance.');
  }
  const grants = await database.pool.query(`SELECT g.clerk_subject FROM user_access_grants g
    JOIN users u ON u.id=g.user_id WHERE g.revoked_at IS NULL AND u.role='Owner'`);
  if (grants.rows.length !== 1) throw new Error('Exactly one previously approved development Owner is required; no test grants are created.');
  const subject = grants.rows[0].clerk_subject;
  const user = await clerkClient.users.getUser(subject);
  if (!user.emailAddresses.some((a: { verification?: { status?: string } }) => a.verification?.status === 'verified')) {
    throw new Error('Existing approved Owner must have a verified Clerk email.');
  }
  const ticket = await clerkClient.signInTokens.createSignInToken({ userId: subject, expiresInSeconds: 120 });
  mkdirSync(authDir, { recursive: true, mode: 0o700 });
  const browser = await chromium.launch({
    ...config.projects[0].use.launchOptions,
    ...(settingsBrowserPath() ? { executablePath: settingsBrowserPath() } : {}),
    headless: true,
  });
  authBrowser = browser;
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    authPage = page;
    await page.goto(`${settingsTargets().appURL}/login`);
    await page.waitForFunction(() => Boolean((window as any).Clerk?.loaded), { timeout: 30_000 });
    const sessionId = await page.evaluate(async (value) => {
      const clerk = (window as any).Clerk;
      const signIn = await clerk.client.signIn.create({ strategy: 'ticket', ticket: value });
      if (!signIn.createdSessionId) throw new Error('Development sign-in did not create a session.');
      await clerk.setActive({ session: signIn.createdSessionId });
      return signIn.createdSessionId as string;
    }, ticket.token);
    writeFileSync(sessionPath, JSON.stringify({ sessionId }), { mode: 0o600 });
    await context.storageState({ path: statePath });
    await refreshBrowserToken();
    // Test pages deliberately simulate offline devices and altered clocks.
    // Refresh auth in this separate, unmodified browser instead.
    refreshTimer = setInterval(() => { void refreshBrowserToken().catch(() => {
      console.error('[settings-release] Development test session refresh failed; API authorization remains fail-closed.');
    }); }, 15_000);
    refreshTimer.unref();
    chmodSync(statePath, 0o600);
  } catch (error) { await browser.close(); authBrowser = undefined; throw error; }
}

export async function releaseToken(_page?: Page) {
  // Only real browser-minted tokens include the required authorized party (azp).
  // Workers read an atomically refreshed private file, never print its contents.
  // Signature, issuer, expiry and grants are still enforced by the real API.
  return readFileSync(tokenPath, 'utf8');
}

export async function cleanupReleaseAuth() {
  try {
    const { sessionId } = JSON.parse(readFileSync(sessionPath, 'utf8'));
    await clerkClient.sessions.revokeSession(sessionId);
  } finally {
    if (refreshTimer) clearInterval(refreshTimer);
    await authBrowser?.close();
    authBrowser = undefined;
    authPage = undefined;
    rmSync(authDir, { recursive: true, force: true });
  }
}
