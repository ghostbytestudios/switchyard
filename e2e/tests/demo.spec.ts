import { expect, test, type Page } from '@playwright/test';

async function enterDemo(page: Page) {
  await page.goto('/demo');
  await page.getByRole('button', { name: 'Enter the demo' }).click();
  await expect(page).toHaveURL(/\/workflows$/);
}

async function openTriage(page: Page) {
  await enterDemo(page);
  await page.getByRole('link', { name: /Support ticket triage/ }).first().click();
  await expect(page).toHaveURL(/\/workflows\/[0-9a-f-]+$/);
  await expect(page.getByText('Engine ready')).toBeVisible();
}

test('the demo opens the shared workspace', async ({ page }) => {
  await enterDemo(page);
  await expect(page.getByRole('heading', { name: 'Workflows in Acme Support' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Support ticket triage/ }).first()).toBeVisible();
  await expect(page.getByRole('link', { name: /Incident summary/ }).first()).toBeVisible();
});

test('a run stops for approval and finishes after the approval', async ({ page }) => {
  await openTriage(page);
  await page.getByRole('button', { name: 'Run workflow' }).click();
  await expect(page.getByText('Waiting for approval').first()).toBeVisible();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('Succeeded').first()).toBeVisible();
  await expect(page.getByText('Final output')).toBeVisible();
});

test('a rejection sends the draft back to the writer before the approval', async ({ page }) => {
  await openTriage(page);
  await page.getByRole('button', { name: 'Run workflow' }).click();
  await expect(page.getByRole('button', { name: 'Reject', exact: true })).toBeVisible();
  await page.getByText('Events', { exact: true }).click();
  await expect(page.getByText('Reply writer attempt 1')).toBeVisible();
  await page.getByRole('button', { name: 'Reject', exact: true }).click();
  await expect(page.getByText('Reply writer attempt 2')).toBeVisible();
  await expect(page.getByText('Waiting for approval').first()).toBeVisible();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('Succeeded').first()).toBeVisible();
});

test('a workflow from a template saves a new version', async ({ page }) => {
  await enterDemo(page);
  const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Incident summary' }) });
  await card.getByRole('button', { name: 'Use template' }).click();
  await expect(page).toHaveURL(/\/workflows\/[0-9a-f-]+$/);
  await expect(page.getByText('Saved as v1')).toBeVisible();
  await page.getByRole('button', { name: 'Add node' }).click();
  await page.getByRole('button', { name: 'Note', exact: true }).click();
  await expect(page.getByText('Unsaved changes')).toBeVisible();
  await page.getByRole('button', { name: 'Save version' }).click();
  await expect(page.getByText('Saved as v2')).toBeVisible();
});

test('a for-each workflow routes each ticket of a list', async ({ page }) => {
  await enterDemo(page);
  const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Ticket batch routing' }) });
  await card.getByRole('button', { name: 'Use template' }).click();
  await expect(page).toHaveURL(/\/workflows\/[0-9a-f-]+$/);
  await expect(page.getByText('Engine ready')).toBeVisible();
  await page.getByRole('button', { name: 'Run workflow' }).click();
  await expect(page.getByText('Succeeded').first()).toBeVisible();
  await expect(page.getByText('For each, 3 items')).toBeVisible();
  await expect(page.getByText('Final output')).toBeVisible();
  await expect(page.getByText(/technical: The dashboard shows a 502 error/).first()).toBeVisible();
});

test('the builder adds a sub-workflow node and reports a node without a workflow', async ({ page }) => {
  await enterDemo(page);
  const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Incident summary' }) });
  await card.getByRole('button', { name: 'Use template' }).click();
  await expect(page.getByText('Saved as v1')).toBeVisible();
  await page.getByRole('button', { name: 'Add node' }).click();
  await page.getByRole('button', { name: 'Sub-workflow', exact: true }).click();
  await expect(page.getByLabel('Workflow', { exact: true })).toBeVisible();
  await expect(page.getByText('Run a workflow (config.workflowId): Select a workflow.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save version' })).toBeDisabled();
  await page.getByLabel('Workflow', { exact: true }).selectOption({ label: 'Support ticket triage' });
  await page.getByLabel('Run one time for each item of a list').check();
  await expect(page.getByLabel('Parallel runs')).toHaveValue('1');
  await page.getByRole('button', { name: 'Save version' }).click();
  await expect(page.getByText('Saved as v2')).toBeVisible();
});

test('the demo shows the fault injection panel and the simulated model', async ({ page }) => {
  await openTriage(page);
  await expect(page.getByRole('heading', { name: 'Fault injection' })).toBeVisible();
  await expect(page.getByLabel('Seed')).toBeVisible();
  await page.getByRole('button', { name: 'Add node' }).click();
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  await expect(page.getByLabel('Model', { exact: true })).toHaveValue('simulated');
  await expect(page.getByLabel('Persona')).toBeVisible();
});

test('the sign-in page offers the demo', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('link', { name: 'Try the demo' })).toBeVisible();
});

test('the demo keeps the connectors off', async ({ page }) => {
  await enterDemo(page);
  await page.getByRole('link', { name: 'Connectors' }).click();
  await expect(page.getByRole('heading', { name: 'Connections in Acme Support' })).toBeVisible();
  await expect(page.getByText('Connectors are off in the demo workspace.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add connection' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add server' })).toHaveCount(0);
});
