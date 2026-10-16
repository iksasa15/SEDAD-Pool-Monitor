import { test, expect, apiURL, unique, openSettings, closeModal, submit, gateRequest } from './fixtures';

test('members: failed writes stay unsaved; pending CRUD is disabled; saved CRUD survives reload', async ({ page, request, owned }) => {
  const name = unique('member');
  const edited = `${name} edited`;
  const email = `${name.replaceAll(' ', '-').toLowerCase()}@example.test`;
  owned.emails.add(email);
  await openSettings(page);
  await page.getByTestId('setting-add-member').click();
  await page.getByTestId('member-name-input').fill(name);
  await page.getByTestId('member-email-input').fill(email);
  await page.getByTestId('member-role-caregiver').click();
  const save = page.getByTestId('save-member');
  await submit(page, save, 'POST', '/family-members', { fail: true });
  await expect(page.getByTestId('member-name-input')).toHaveValue(name);
  expect((await (await request.get(`${apiURL}/family-members`)).json())
    .some((item: { email: string }) => item.email === email)).toBe(false);
  const created = await submit(page, save, 'POST', '/family-members');
  await expect(page.getByTestId('settings-action-modal')).toBeHidden();
  await page.reload();
  await expect(page.getByRole('button', { name: `Edit ${name}`, exact: true })).toBeVisible();
  expect(await (await request.get(`${apiURL}/family-members/${created.id}`)).json()).toMatchObject({ name, email, role: 'Caregiver' });

  await page.getByRole('button', { name: `Edit ${name}`, exact: true }).click();
  await page.getByTestId('member-name-input').fill(edited);
  const editSave = page.getByTestId('save-member-changes');
  await submit(page, editSave, 'PATCH', `/family-members/${created.id}`, { fail: true });
  await expect(page.getByTestId('member-name-input')).toHaveValue(edited);
  expect(await (await request.get(`${apiURL}/family-members/${created.id}`)).json()).toMatchObject({ name });
  await submit(page, editSave, 'PATCH', `/family-members/${created.id}`);
  await expect(page.getByTestId('settings-action-modal')).toBeHidden();
  await page.reload();
  await expect(page.getByRole('button', { name: `Edit ${edited}`, exact: true })).toBeVisible();

  await page.getByRole('button', { name: `Remove ${edited}`, exact: true }).click();
  const remove = page.getByTestId('confirm-remove-member');
  await submit(page, remove, 'DELETE', `/family-members/${created.id}`, { fail: true });
  expect((await request.get(`${apiURL}/family-members/${created.id}`)).status()).toBe(200);
  await submit(page, remove, 'DELETE', `/family-members/${created.id}`);
  await expect(page.getByTestId('settings-action-modal')).toBeHidden();
  await page.reload();
  await expect(page.getByRole('button', { name: `Edit ${edited}`, exact: true })).toHaveCount(0);
  expect((await request.get(`${apiURL}/family-members/${created.id}`)).status()).toBe(404);
});

test('contacts: failed writes retain the form/record; pending CRUD is disabled; CRUD survives reload', async ({ page, request, owned }) => {
  const name = unique('contact');
  const edited = `${name} edited`;
  owned.contacts.add(name); owned.contacts.add(edited);
  await openSettings(page);
  await page.getByTestId('setting-emergency-contacts').click();
  await page.getByTestId('add-emergency-contact').click();
  await page.getByTestId('emergency-contact-name-input').fill(name);
  await page.getByTestId('emergency-contact-phone-input').fill('+966500000099');
  const save = page.getByTestId('save-emergency-contact');
  await submit(page, save, 'POST', '/emergency-contacts', { fail: true });
  await expect(page.getByTestId('emergency-contact-name-input')).toHaveValue(name);
  expect((await (await request.get(`${apiURL}/emergency-contacts`)).json())
    .some((item: { name: string }) => item.name === name)).toBe(false);
  const created = await submit(page, save, 'POST', '/emergency-contacts');
  await expect(page.getByTestId(`emergency-contact-${created.id}`)).toContainText(name);
  await page.reload();
  await page.getByTestId('setting-emergency-contacts').click();
  await expect(page.getByTestId(`emergency-contact-${created.id}`)).toContainText('+966500000099');
  await page.getByTestId(`edit-contact-${created.id}`).click();
  await page.getByTestId('emergency-contact-name-input').fill(edited);
  await page.getByTestId('emergency-contact-phone-input').fill('+966500000088');
  await submit(page, save, 'PATCH', `/emergency-contacts/${created.id}`, { fail: true });
  await expect(page.getByTestId('emergency-contact-name-input')).toHaveValue(edited);
  expect(await (await request.get(`${apiURL}/emergency-contacts/${created.id}`)).json()).toMatchObject({ name, phone: '+966500000099' });
  await submit(page, save, 'PATCH', `/emergency-contacts/${created.id}`);
  await expect(page.getByTestId(`emergency-contact-${created.id}`)).toContainText(edited);
  await page.reload();
  await page.getByTestId('setting-emergency-contacts').click();
  await expect(page.getByTestId(`emergency-contact-${created.id}`)).toContainText('+966500000088');
  await page.getByTestId(`delete-contact-${created.id}`).click();
  const remove = page.getByTestId('confirm-delete-contact');
  await submit(page, remove, 'DELETE', `/emergency-contacts/${created.id}`, { fail: true });
  expect((await request.get(`${apiURL}/emergency-contacts/${created.id}`)).status()).toBe(200);
  await submit(page, remove, 'DELETE', `/emergency-contacts/${created.id}`);
  await expect(page.getByTestId(`emergency-contact-${created.id}`)).toHaveCount(0);
  await page.reload();
  await page.getByTestId('setting-emergency-contacts').click();
  await expect(page.getByTestId(`emergency-contact-${created.id}`)).toHaveCount(0);
  expect((await request.get(`${apiURL}/emergency-contacts/${created.id}`)).status()).toBe(404);
});

test('connected devices: pending controls disable; failed manual save rolls back; real saves survive reload', async ({ page, request, isolatedNet }) => {
  await openSettings(page);
  await page.getByTestId('setting-connected-devices').click();
  const card = page.getByTestId('connected-device-safety-net');
  const raise = page.getByTestId('raise-safety-net');
  const lower = page.getByTestId('lower-safety-net');
  await expect(card).toContainText('Lowered');
  const path = `/pool/devices/${isolatedNet}/safety-net-actions`;
  await submit(page, raise, 'POST', path, { fail: true, alsoDisabled: [lower] });
  await expect(card).toContainText('Lowered');
  expect(await (await request.get(`${apiURL}/pool/devices/${isolatedNet}`)).json()).toMatchObject({ status: 'Lowered' });
  await submit(page, raise, 'POST', path, { alsoDisabled: [lower] });
  await expect(card).toContainText('Raised');
  await page.reload();
  await page.getByTestId('setting-connected-devices').click();
  await expect(card).toContainText('Raised');
  await submit(page, lower, 'POST', path, { alsoDisabled: [raise] });
  await expect(card).toContainText('Lowered');
  await page.reload();
  await page.getByTestId('setting-connected-devices').click();
  await expect(card).toContainText('Lowered');
  expect(await (await request.get(`${apiURL}/pool/devices/${isolatedNet}`)).json()).toMatchObject({ status: 'Lowered' });
});

test('automatic device PATCH failure restores the last saved status in the same app session', async ({ page, isolatedNet, request }) => {
  const now = new Date().toISOString();
  const alert = {
    id: unique('mock-alert'), alertType: 'Possible drowning detected', riskScore: 92,
    time: 'Test event', occurredAt: now, status: 'Active', response: null, category: 'Test',
  };
  await page.route('**/api/alerts/test', (route) => route.fulfill({ status: 201, json: alert }));
  await page.route('**/api/alerts', (route) => route.fulfill({ json: [alert] }));
  await page.route('**/api/users/user-sara/notification-preferences', (route) =>
    route.fulfill({ json: { emergencyAlerts: false, safetyNetUpdates: false, waterConditionAlerts: false } }));
  const gate = await gateRequest(page, 'PATCH', `/pool/devices/${isolatedNet}`, true);
  // Expo can retain a previous Home screen in the navigation stack. The last
  // instance is the newly active Home after returning from Emergency.
  const homeCard = page.getByTestId('home-safety-net-card').last();
  try {
    await page.goto('/(tabs)');
    await expect(homeCard).toContainText('Lowered');
    await page.getByTestId('open-emergency-alert').click();
    await gate.seen;
    await expect(homeCard).toContainText('Raised');
    gate.release();
    await expect(page.getByTestId('emergency-home')).toBeVisible();
    await page.getByTestId('emergency-home').click();
    await expect(homeCard).toContainText('Lowered');
    // Native navigation, not page.goto/reload: inspect the rolled-back in-memory state.
    await page.getByTestId('home-account').last().click();
    await page.getByTestId('setting-connected-devices').click();
    await expect(page.getByTestId('connected-device-safety-net')).toContainText('Lowered');
    expect(await (await request.get(`${apiURL}/pool/devices/${isolatedNet}`)).json()).toMatchObject({ status: 'Lowered' });
  } finally { await gate.dispose(); }
});

test('initial loading is explicit and does not show misleading empty states', async ({ page }) => {
  const gates = await Promise.all(['/family-members', '/emergency-contacts', '/pool/devices']
    .map((path) => gateRequest(page, 'GET', path)));
  try {
    await openSettings(page);
    await Promise.all(gates.map((gate) => gate.seen));
    await expect(page.getByText('Loading members…')).toBeVisible();
    await page.getByTestId('setting-emergency-contacts').click();
    await expect(page.getByText('Loading emergency contacts…')).toBeVisible();
    await expect(page.getByText('No emergency contacts yet')).toHaveCount(0);
    await closeModal(page);
    await page.getByTestId('setting-connected-devices').click();
    await expect(page.getByText('Loading connected devices…')).toBeVisible();
    await expect(page.getByText('No connected devices')).toHaveCount(0);
    for (const gate of gates) gate.release();
    await expect(page.getByText('Loading connected devices…')).toHaveCount(0);
    await expect(page.getByTestId('connected-device-safety-net')).toBeVisible();
  } finally { for (const gate of gates) await gate.dispose(); }
});

test('unavailable reads show read-only demo data; failed writes are not saved; Retry restores API data', async ({ page, request }) => {
  let offline = true;
  const paths = ['/api/family-members', '/api/emergency-contacts', '/api/pool/devices'];
  await page.route((url) => paths.some((path) => url.pathname === path || url.pathname.startsWith(`${path}/`)), async (route) => {
    if (offline) await route.fulfill({ status: 503, json: { error: 'Intentional test outage' } });
    else await route.continue();
  });
  await openSettings(page);
  await expect(page.getByText('API unavailable. Showing read-only demo data.').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit Omar Al Salem', exact: true })).toBeVisible();
  const name = unique('offline-member');
  await page.getByTestId('setting-add-member').click();
  await page.getByTestId('member-name-input').fill(name);
  await page.getByTestId('member-email-input').fill(`${name.replaceAll(' ', '-')}@example.test`);
  await page.getByTestId('member-role-family-member').click();
  const error = page.waitForEvent('dialog');
  await page.getByTestId('save-member').click();
  const dialog = await error; expect(dialog.message()).toContain('not saved'); await dialog.accept();
  await expect(page.getByTestId('member-name-input')).toHaveValue(name);
  await closeModal(page);
  await expect(page.getByRole('button', { name: `Edit ${name}`, exact: true })).toHaveCount(0);
  await page.getByTestId('setting-emergency-contacts').click();
  await expect(page.getByText('API unavailable. Showing read-only demo data.').last()).toBeVisible();
  await expect(page.getByTestId('emergency-contact-contact-sara')).toBeVisible();
  await page.getByTestId('add-emergency-contact').click();
  const contactName = unique('offline-contact');
  await page.getByTestId('emergency-contact-name-input').fill(contactName);
  await page.getByTestId('emergency-contact-phone-input').fill('+966500000077');
  const contactError = page.waitForEvent('dialog');
  await page.getByTestId('save-emergency-contact').click();
  const contactDialog = await contactError;
  expect(contactDialog.message()).toContain('not saved');
  await contactDialog.accept();
  await expect(page.getByTestId('emergency-contact-name-input')).toHaveValue(contactName);
  await closeModal(page);
  await page.getByTestId('setting-connected-devices').click();
  await expect(page.getByText('API unavailable. Showing read-only demo data.').last()).toBeVisible();
  await expect(page.getByTestId('connected-device-safety-net')).toContainText('Lowered');
  const netError = page.waitForEvent('dialog');
  await page.getByTestId('raise-safety-net').click();
  const netDialog = await netError;
  expect(netDialog.message()).toContain('not saved');
  await netDialog.accept();
  await expect(page.getByTestId('connected-device-safety-net')).toContainText('Lowered');
  await expect(page.getByText('API unavailable. Showing read-only demo data.').last()).toBeVisible();
  offline = false;
  await page.getByRole('button', { name: 'Retry loading connected devices' }).click();
  await expect(page.getByRole('button', { name: 'Retry loading connected devices' })).toHaveCount(0);
  await closeModal(page);
  await page.getByRole('button', { name: 'Retry loading members' }).click();
  await expect(page.getByRole('button', { name: 'Retry loading members' })).toHaveCount(0);
  await page.getByTestId('setting-emergency-contacts').click();
  await page.getByRole('button', { name: 'Retry loading emergency contacts' }).click();
  await expect(page.getByRole('button', { name: 'Retry loading emergency contacts' })).toHaveCount(0);
  expect((await (await request.get(`${apiURL}/family-members`)).json())
    .some((item: { name: string }) => item.name === name)).toBe(false);
  expect((await (await request.get(`${apiURL}/emergency-contacts`)).json())
    .some((item: { name: string }) => item.name === contactName)).toBe(false);
});

test('successful empty API lists stay empty instead of resurrecting demo data', async ({ page }) => {
  for (const path of ['family-members', 'emergency-contacts', 'pool/devices']) {
    await page.route(`**/api/${path}`, (route) => route.fulfill({ json: [] }));
  }
  await openSettings(page);
  await expect(page.getByText('Loading members…')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Edit Omar Al Salem', exact: true })).toHaveCount(0);
  await expect(page.getByText('API unavailable. Showing read-only demo data.')).toHaveCount(0);
  await page.getByTestId('setting-emergency-contacts').click();
  await expect(page.getByTestId('emergency-contact-contact-sara')).toHaveCount(0);
  await expect(page.getByText('No emergency contacts yet.')).toBeVisible();
  await closeModal(page);
  await page.getByTestId('setting-connected-devices').click();
  await expect(page.getByText('No connected devices are available.')).toBeVisible();
});
