import { expect, test } from '@playwright/test';

const password = 'correct horse battery';

test('a person makes a local account, signs out and signs in again', async ({ page }) => {
  const email = `e2e-${Date.now()}@example.test`;

  await page.goto('/login');
  await page.getByRole('link', { name: 'Create an account' }).click();
  await expect(page.getByRole('heading', { name: 'Create an account' })).toBeVisible();
  await page.getByLabel('Name').fill('Edith Example');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/workflows$/);
  await expect(page.getByRole('heading', { name: /Edith Example's workspace/ })).toBeVisible();
  await expect(page.getByText('No workflows yet.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Start from a template' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Use template' })).toHaveCount(0);
  await expect(page.getByText('You are in the shared demo workspace.')).toHaveCount(0);

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);

  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password').fill('wrong horse battery');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('p[role="alert"]')).toContainText('The email or the password is incorrect');

  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/workflows$/);
});

test('a sign-up cannot take an email that already has an account', async ({ page }) => {
  await page.goto('/login?mode=signup');
  await page.getByLabel('Name').fill('Intruder');
  await page.getByLabel('Email address').fill('demo@switchyard.dev');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.locator('p[role="alert"]')).toContainText('already there');
});
