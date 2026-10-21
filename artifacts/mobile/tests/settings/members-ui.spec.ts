import { test, expect } from './fixtures';

test('members UI: invite controls are hidden and Add member still opens', async ({ page }) => {
  await page.goto('/settings');
  await expect(page.getByText('Members', { exact: true })).toBeVisible();
  await expect(page.getByText('Create invite code', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel(/Invitation code/)).toHaveCount(0);
  await page.getByText('Add member', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Close Add family member', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Member name', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Member email', exact: true })).toBeVisible();
  await expect(page.getByTestId('settings-invite-copy')).toHaveCount(0);
  await page.getByRole('button', { name: 'Close Add family member', exact: true }).click();
  await expect(page.getByText('Members', { exact: true })).toBeVisible();
});
