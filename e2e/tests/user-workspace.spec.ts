import { expect, test, type Page } from '@playwright/test';

async function signUp(page: Page, name: string) {
  await page.goto('/login?mode=signup');
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Email address').fill(`e2e-user-${Date.now()}@example.test`);
  await page.getByLabel('Password').fill('correct horse battery');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/workflows$/);
}

async function createBlank(page: Page, name: string) {
  await page.getByRole('button', { name: 'New workflow' }).click();
  const dialog = page.getByRole('dialog', { name: 'New workflow' });
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByRole('button', { name: 'Create workflow' }).click();
  await expect(page).toHaveURL(/\/workflows\/[0-9a-f-]+$/);
  await expect(page.getByText('Engine ready')).toBeVisible();
}

test('a user workspace starts empty and shows no demo text', async ({ page }) => {
  await signUp(page, 'Uma User');
  await expect(page.getByText('No workflows yet. Select New workflow to start with an empty canvas.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Start from a template' })).toHaveCount(0);
  const templates = await page.request.post('/api/workflows', { data: { template: 'incident-summary' } });
  expect(templates.status()).toBe(403);
  await page.goto('/runs');
  await expect(page.getByText('The cost is an estimate.')).toBeVisible();
  await expect(page.getByText(/simulated/i)).toHaveCount(0);
  await page.goto('/variables');
  await expect(page.getByText('No variables yet.')).toBeVisible();
});

test('the builder of a user workspace has no fault injection, no simulated model and no sample tools', async ({ page }) => {
  await signUp(page, 'Bea Builder');
  await createBlank(page, 'Clean builder');
  const workflowUrl = page.url();
  await expect(page.getByRole('heading', { name: 'Fault injection' })).toHaveCount(0);
  await expect(page.getByLabel('Seed')).toHaveCount(0);

  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const model = page.getByLabel('Model', { exact: true });
  await expect(model.locator('option')).toHaveText(['Select a model']);
  await expect(page.getByLabel('Persona')).toHaveCount(0);
  await expect(page.getByText('None. Add a custom tool or an MCP server on the')).toBeVisible();
  const problem = page.getByText('The node "New agent" has no model. Select a model in the node settings.');
  await expect(problem).toBeVisible();
  await page.getByRole('button', { name: 'Save version' }).click();
  await expect(page.getByText('Saved as v2')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run workflow' })).toBeDisabled();
  const refused = await page.request.post(`${workflowUrl.replace('/workflows/', '/api/workflows/')}/runs`, { data: { input: { text: 'Hello' } } });
  expect(refused.status()).toBe(400);

  const key = await page.request.post('/api/keys', { data: { provider: 'anthropic', label: 'Team key', key: 'e2e-test-key-value-000001' } });
  expect(key.ok()).toBe(true);
  await page.reload();
  await expect(page.getByText('Engine ready')).toBeVisible();
  await page.locator('.react-flow__node').getByText('New agent', { exact: true }).click();
  await expect(model.locator('option')).toHaveText(['Select a model', 'Team key (Anthropic)']);
  await model.selectOption({ label: 'Team key (Anthropic)' });
  await expect(problem).toHaveCount(0);
  await expect(model.locator('option')).toHaveText(['Team key (Anthropic)']);

  await page.getByRole('button', { name: 'Add node' }).click();
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('New agent');
  await expect(model).not.toHaveValue('simulated');
  await expect(page.locator('ul.problems')).toHaveCount(0);
});
