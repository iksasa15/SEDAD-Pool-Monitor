import { test, expect, apiURL, unique, openSettings } from './fixtures';

test('member connection: same-origin save survives refresh with the old API host blocked', async ({ page, owned }) => {
  const name = unique('connection member');
  const email = `${name.replaceAll(' ', '-').toLowerCase()}@example.test`;
  owned.emails.add(email);
  const oldOrigin = new URL(apiURL).origin;
  const oldRequests: string[] = [];
  const failedRequests: string[] = [];
  const matchesOldAPI = (url: URL) => url.origin === oldOrigin && url.pathname.startsWith('/api/');
  await page.route(matchesOldAPI, async (route) => {
    oldRequests.push(route.request().method());
    await route.abort('blockedbyclient');
  });
  const onFailed = (request: import('@playwright/test').Request) => {
    if (new URL(request.url()).pathname.startsWith('/api/')) failedRequests.push(request.method());
  };
  page.on('requestfailed', onFailed);
  try {
    await openSettings(page);
    const previewOrigin = new URL(page.url()).origin;
    expect(previewOrigin).not.toBe(oldOrigin);
    await page.getByTestId('setting-add-member').click();
    await page.getByTestId('member-name-input').fill(name);
    await page.getByTestId('member-email-input').fill(email);
    await page.getByTestId('member-role-guest').click();
    const savedResponse = page.waitForResponse((response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/family-members');
    await page.getByTestId('save-member').click();
    const response = await savedResponse;
    expect(response.status()).toBe(201);
    expect(new URL(response.url()).origin).toBe(previewOrigin);
    const member = await response.json();
    await expect(page.getByTestId('settings-action-modal')).toBeHidden();
    await page.reload();
    await expect(page.getByRole('button', { name: `Edit ${name}`, exact: true })).toBeVisible();
    const read = await page.evaluate(async (id: string) => {
      const response = await fetch(`/api/family-members/${encodeURIComponent(id)}`);
      return { status: response.status, body: await response.json() };
    }, member.id);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ id: member.id, name, email, role: 'Guest' });
    expect(oldRequests).toEqual([]);
    expect(failedRequests).toEqual([]);
  } finally {
    page.off('requestfailed', onFailed);
    await page.unrouteAll({ behavior: 'wait' });
  }
});
