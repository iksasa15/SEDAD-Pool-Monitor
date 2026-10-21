import { test, expect } from './fixtures';

test.use({ timezoneId: 'America/Los_Angeles' });

test('history timezone: alerts and manual activity display Riyadh dates from UTC', async ({ page }) => {
  // A non-Riyadh device timezone must not influence History.
  await page.clock.setFixedTime(new Date('2026-10-21T22:00:00Z'));
  await page.route('**/api/alerts', (route) => route.fulfill({ json: [{
    id: 'timezone-alert', alertType: 'Possible drowning detected',
    occurredAt: '2026-10-21T21:30:45.000Z',
    time: 'Incorrect server-local label', riskScore: 92, status: 'Responded',
    response: 'Test responder', category: 'Safety test', safetyNetStatus: 'Raised',
  }] }));
  await page.route('**/api/pool/safety-net-activity', (route) => route.fulfill({ json: [{
    id: 'timezone-manual', deviceId: 'timezone-net',
    occurredAt: '2026-10-21T21:30:45.000Z', status: 'Lowered',
    responderId: 'timezone-user', responder: 'Test responder', category: 'Safety Net',
  }] }));
  await page.goto('/history');
  const alert = page.getByTestId('history-alert-timezone-alert');
  const manual = page.getByTestId('safety-net-activity-timezone-manual');
  await expect(alert).toContainText('Today · 12:30 AM');
  await expect(alert).not.toContainText('Incorrect server-local label');
  await expect(manual).toContainText('10/22/2026, 12:30:45 AM');
  await page.reload();
  await expect(alert).toContainText('Today · 12:30 AM');
  await page.getByTestId('history-filter-real').click();
  await expect(alert).toBeVisible();
  await expect(manual).toHaveCount(0);
  await page.getByTestId('history-filter-false-alarm').click();
  await expect(alert).toHaveCount(0);
  await page.getByTestId('history-filter-all').click();
  await expect(manual).toBeVisible();
});
