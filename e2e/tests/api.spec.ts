import { expect, test, type Page } from '@playwright/test';

async function signUp(page: Page) {
  await page.goto('/login?mode=signup');
  await page.getByLabel('Name').fill('Avery Example');
  await page.getByLabel('Email address').fill(`api-${Date.now()}@example.test`);
  await page.getByLabel('Password').fill('correct horse battery');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/workflows$/);
}

async function makeKey(page: Page, name: string): Promise<string> {
  await page.getByRole('link', { name: 'API keys' }).click();
  await expect(page.getByRole('heading', { name: /^API keys in / })).toBeVisible();
  await page.getByLabel('Name').fill(name);
  await page.getByRole('button', { name: 'Make API key' }).click();
  const key = (await page.getByTestId('new-api-key').textContent()) ?? '';
  expect(key).toMatch(/^sy_[A-Za-z0-9_-]{32}$/);
  return key;
}

test('an owner makes an API key, sees it one time and revokes it', async ({ page }) => {
  await signUp(page);
  const key = await makeKey(page, 'Billing service');
  await expect(page.getByText('Copy this key now. You cannot see it again.')).toBeVisible();
  const row = page.getByRole('listitem').filter({ hasText: 'Billing service' });
  await expect(row).toContainText(`${key.slice(0, 7)}…`);

  await page.reload();
  await expect(page.getByTestId('new-api-key')).toHaveCount(0);
  await expect(page.getByText(key)).toHaveCount(0);
  await expect(row).toBeVisible();

  await row.getByRole('button', { name: 'Revoke' }).click();
  await expect(page.getByText('No API keys yet.')).toBeVisible();
});

test('the demo workspace cannot make an API key', async ({ page }) => {
  await page.goto('/demo');
  await page.getByRole('button', { name: 'Enter the demo' }).click();
  await expect(page).toHaveURL(/\/workflows$/);
  await page.getByRole('link', { name: 'API keys' }).click();
  await expect(page.getByText('API keys are off in the demo workspace.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Make API key' })).toHaveCount(0);
  const res = await page.request.post('/api/api-keys', { data: { name: 'Demo key' } });
  expect(res.status()).toBe(403);
});
