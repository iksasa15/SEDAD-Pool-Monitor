import { eq } from 'drizzle-orm';
import { test, expect, apiURL } from './fixtures';

test('alert history: test emergency is saved once and survives refresh with responder and net snapshot', async ({
  page, request, isolatedNet, databaseReady,
}) => {
  const identityResponse = await request.get(`${apiURL}/auth/me`);
  expect(identityResponse.status()).toBe(200);
  const identity = await identityResponse.json();
  expect(identity.role).toBe('Owner');
  expect(identity.name).toEqual(expect.any(String));
  let createdId: string | undefined;
  const creations: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/alerts/test')
      creations.push(request.url());
  });
  // Accept web response confirmations concurrently with their triggering click.
  const acceptDialog = async (dialog: import('@playwright/test').Dialog) => { await dialog.accept(); };
  page.on('dialog', acceptDialog);
  try {
    await page.goto('/(tabs)');
    await expect(page.getByTestId('home-safety-net-card').last()).toContainText('Lowered');
    const createdResponse = page.waitForResponse((response) =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/alerts/test');
    await page.getByTestId('open-emergency-alert').last().click();
    const response = await createdResponse;
    expect(response.status()).toBe(201);
    expect(response.request().postDataJSON()).toMatchObject({ safetyNetDeviceId: isolatedNet });
    const created = await response.json();
    createdId = created.id;
    expect(created).toMatchObject({
      alertType: 'Possible drowning detected', riskScore: 92, status: 'Active',
      response: null, safetyNetStatus: 'Raised', category: 'Safety test',
    });
    expect(Number.isFinite(Date.parse(created.occurredAt))).toBe(true);
    expect(created.time).toEqual(expect.any(String));
    await expect(page).toHaveURL(/\/emergency$/);
    const acknowledgedResponse = page.waitForResponse((response) =>
      response.request().method() === 'PATCH' && new URL(response.url()).pathname === `/api/alerts/${created.id}`);
    await page.getByTestId('respond-to-alert').click();
    expect((await acknowledgedResponse).status()).toBe(200);
    await expect(page.getByTestId('respond-to-alert')).toContainText('on the way');
    await page.getByTestId('emergency-home').click();
    await expect(page.getByTestId('home-safety-net-card').last()).toContainText('Raised');
    await page.getByRole('tab', { name: 'History', exact: true }).click();
    const card = page.getByTestId(`history-alert-${created.id}`);
    await expect(card).toContainText('Possible drowning detected');
    await expect(card).toContainText('Responded');
    await expect(card).toContainText(identity.name);
    await expect(card).toContainText('92');
    await page.reload();
    await expect(card).toBeVisible();
    await expect(card).toContainText('Responded');
    await page.getByTestId('history-filter-real').click();
    await expect(card).toBeVisible();
    await page.getByTestId('history-filter-false-alarm').click();
    await expect(card).toHaveCount(0);
    await page.getByTestId('history-filter-all').click();
    await expect(card).toBeVisible();
    const saved = await request.get(`${apiURL}/alerts/${created.id}`);
    expect(saved.status()).toBe(200);
    expect(await saved.json()).toMatchObject({
      id: created.id, occurredAt: created.occurredAt, riskScore: 92,
      status: 'Responded', response: identity.name, safetyNetStatus: 'Raised',
    });
    const rows = await databaseReady.db.select().from(databaseReady.poolAlerts)
      .where(eq(databaseReady.poolAlerts.id, created.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ riskScore: 92, status: 'Responded', responder: identity.name, safetyNetStatus: 'Raised' });
    expect(creations).toHaveLength(1);
  } finally {
    page.off('dialog', acceptDialog);
    // Only the exact alert returned by this test's POST is owned by this test.
    if (createdId) await databaseReady.db.delete(databaseReady.poolAlerts)
      .where(eq(databaseReady.poolAlerts.id, createdId));
  }
});
