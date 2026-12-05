import { expect, test, type Page } from '@playwright/test';

async function enterDemo(page: Page) {
  await page.goto('/demo');
  await page.getByRole('button', { name: 'Enter the demo' }).click();
  await expect(page).toHaveURL(/\/workflows$/);
}

async function createBlank(page: Page, name: string) {
  await page.getByRole('button', { name: 'New workflow' }).click();
  const dialog = page.getByRole('dialog', { name: 'New workflow' });
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByRole('button', { name: 'Create workflow' }).click();
  await expect(page).toHaveURL(/\/workflows\/[0-9a-f-]+$/);
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

test('a new workflow starts with an empty canvas and one start node', async ({ page }) => {
  const name = `Scratch ${Date.now()}`;
  await enterDemo(page);
  await createBlank(page, name);
  await expect(page.getByText('Saved as v1')).toBeVisible();
  await expect(page.locator('.react-flow__node')).toHaveCount(1);
  await expect(page.locator('.react-flow__node').getByText('Start', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Output', exact: true }).click();
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
  await page.getByRole('button', { name: 'Save version' }).click();
  await expect(page.getByText('Saved as v2')).toBeVisible();
});

test('a workflow can be duplicated, renamed and deleted from the list', async ({ page }) => {
  const name = `List ${Date.now()}`;
  const copy = `${name} (copy)`;
  const renamed = `${name} renamed`;
  await enterDemo(page);
  await createBlank(page, name);
  await page.goto('/workflows');

  await page.getByRole('button', { name: `Duplicate ${name}`, exact: true }).click();
  await expect(page.getByRole('link', { name: new RegExp(`${name} \\(copy\\)`) })).toBeVisible();

  await page.getByRole('button', { name: `Rename ${copy}`, exact: true }).click();
  const rename = page.getByRole('dialog', { name: 'Rename workflow' });
  await rename.getByLabel('Name').fill(renamed);
  await rename.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('link', { name: new RegExp(renamed) })).toBeVisible();
  await expect(page.getByRole('link', { name: new RegExp(`${name} \\(copy\\)`) })).toHaveCount(0);

  await page.getByRole('button', { name: `Delete ${renamed}`, exact: true }).click();
  const confirm = page.getByRole('dialog', { name: 'Delete workflow' });
  await expect(confirm.getByText('You cannot undo this.')).toBeVisible();
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('link', { name: new RegExp(renamed) })).toBeVisible();

  await page.getByRole('button', { name: `Delete ${renamed}`, exact: true }).click();
  await confirm.getByRole('button', { name: 'Delete workflow' }).click();
  await expect(page.getByRole('link', { name: new RegExp(renamed) })).toHaveCount(0);
  await expect(page.getByRole('link', { name: new RegExp(`${name}\\b`) })).toHaveCount(1);
});

test('an example of the demo workspace cannot be deleted', async ({ page }) => {
  await enterDemo(page);
  await page.getByRole('button', { name: 'Delete Support ticket triage', exact: true }).last().click();
  const confirm = page.getByRole('dialog', { name: 'Delete workflow' });
  await confirm.getByRole('button', { name: 'Delete workflow' }).click();
  await expect(confirm.getByRole('alert')).toContainText('example of the demo workspace');
});

test('an exported file imports as a new workflow', async ({ page }) => {
  const name = `Export ${Date.now()}`;
  await enterDemo(page);
  await createBlank(page, name);
  const id = page.url().split('/').pop()!;
  const exported = await page.request.get(`/api/workflows/${id}/export`);
  expect(exported.ok()).toBe(true);
  const file = { ...(await exported.json()), name: `${name} imported` };

  await page.goto('/workflows');
  await page.getByLabel('Workflow file to import').setInputFiles({
    name: 'workflow.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(file)),
  });
  await expect(page).toHaveURL(/\/workflows\/[0-9a-f-]+$/);
  expect(page.url().split('/').pop()).not.toBe(id);
  await expect(page.getByRole('heading', { name: `${name} imported` })).toBeVisible();

  await page.goto('/workflows');
  await page.getByLabel('Workflow file to import').setInputFiles({
    name: 'other.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ name: 'Not a workflow', steps: [] })),
  });
  await expect(page.getByRole('alert').filter({ hasText: 'not a Switchyard workflow export' })).toBeVisible();
});

test('an n8n workflow imports with a report of the nodes that have no equivalent', async ({ page }) => {
  const name = `From n8n ${Date.now()}`;
  const link = (node: string) => [{ node, type: 'main', index: 0 }];
  const file = {
    name,
    nodes: [
      { name: 'Chat', type: '@n8n/n8n-nodes-langchain.chatTrigger', position: [0, 0], parameters: {} },
      { name: 'Writer', type: '@n8n/n8n-nodes-langchain.agent', position: [220, 0], parameters: { promptType: 'define', text: '={{ $json.chatInput }}', options: { systemMessage: 'Write a short reply.' } } },
      { name: 'Model', type: '@n8n/n8n-nodes-langchain.lmChatOpenAi', position: [220, 200], parameters: { model: { value: 'gpt-4o-mini' } } },
      { name: 'Post to Slack', type: 'n8n-nodes-base.slack', position: [440, 0], parameters: {} },
      { name: 'Reply', type: 'n8n-nodes-base.respondToWebhook', position: [660, 0], parameters: {} },
    ],
    connections: {
      Chat: { main: [link('Writer')] },
      Writer: { main: [link('Post to Slack')] },
      Model: { ai_languageModel: [[{ node: 'Writer', type: 'ai_languageModel', index: 0 }]] },
      'Post to Slack': { main: [link('Reply')] },
    },
  };
  await enterDemo(page);
  await page.getByLabel('Workflow file to import').setInputFiles({
    name: 'n8n.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(file)),
  });
  const dialog = page.getByRole('dialog', { name: 'Import from n8n' });
  await expect(dialog.getByText('4 of 5 nodes have an equivalent in Switchyard.')).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'No equivalent (1)' })).toBeVisible();
  await expect(dialog.getByText('n8n-nodes-base.slack')).toBeVisible();
  await expect(dialog.getByText('n8n used the model "gpt-4o-mini"')).toBeVisible();
  await dialog.getByRole('button', { name: 'Import workflow' }).click();

  await expect(page).toHaveURL(/\/workflows\/[0-9a-f-]+$/);
  await expect(page.getByRole('heading', { name })).toBeVisible();
  await expect(page.getByText('Saved as v1')).toBeVisible();
  const canvas = page.locator('.react-flow');
  await expect(canvas.getByText('Writer', { exact: true })).toBeVisible();
  await expect(canvas.getByText('The n8n node "Post to Slack" (n8n-nodes-base.slack) has no equivalent.')).toBeVisible();
  await expect(canvas.getByText('This workflow came from n8n.')).toBeVisible();
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
});

test('the node palette finds a node, and a drag puts it on the canvas', async ({ page }) => {
  await enterDemo(page);
  await createBlank(page, `Palette ${Date.now()}`);
  const palette = page.getByRole('complementary', { name: 'Node palette' });
  await expect(palette).toBeVisible();
  await expect(palette.getByRole('button', { name: 'Trigger', exact: true })).toHaveAttribute('aria-disabled', 'true');

  await palette.getByLabel('Search nodes').fill('approve');
  await expect(palette.getByRole('button')).toHaveCount(2);
  const approval = palette.getByRole('button', { name: 'Approval', exact: true });
  await approval.dragTo(page.locator('.react-flow__pane'), { targetPosition: { x: 300, y: 320 } });
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('New approval');

  await palette.getByLabel('Search nodes').fill('zzz');
  await expect(palette.getByText('No node agrees with this search.')).toBeVisible();
  await palette.getByRole('button', { name: 'Close the node palette' }).click();
  await expect(palette).toHaveCount(0);
  await page.getByRole('button', { name: 'Add node' }).click();
  await page.getByRole('complementary', { name: 'Node palette' }).getByRole('button', { name: 'Agent', exact: true }).click();
  await expect(page.locator('.react-flow__node')).toHaveCount(3);
});

test('undo, redo and duplicate change the canvas', async ({ page }) => {
  await enterDemo(page);
  await createBlank(page, `History ${Date.now()}`);
  const nodes = page.locator('.react-flow__node');
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  const redo = page.getByRole('button', { name: 'Redo', exact: true });
  await expect(undo).toBeDisabled();

  await page.getByRole('button', { name: 'Output', exact: true }).click();
  await expect(nodes).toHaveCount(2);
  await page.getByRole('button', { name: 'Duplicate', exact: true }).click();
  await expect(nodes).toHaveCount(3);
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('New output copy');

  await undo.click();
  await expect(nodes).toHaveCount(2);
  await undo.click();
  await expect(nodes).toHaveCount(1);
  await expect(page.getByText('Saved as v1')).toBeVisible();
  await expect(undo).toBeDisabled();
  await redo.click();
  await redo.click();
  await expect(nodes).toHaveCount(3);
  await expect(redo).toBeDisabled();

  await page.locator('.react-flow__pane').click({ position: { x: 20, y: 20 } });
  await nodes.filter({ hasText: 'New output copy' }).click();
  await page.keyboard.press('Control+z');
  await expect(nodes).toHaveCount(2);
});

test('the version history puts an old version on the canvas, and a save restores it', async ({ page }) => {
  await enterDemo(page);
  await createBlank(page, `Versions ${Date.now()}`);
  const nodes = page.locator('.react-flow__node');
  await page.getByRole('button', { name: 'Output', exact: true }).click();
  await page.getByRole('button', { name: 'Save version' }).click();
  await expect(page.getByText('Saved as v2')).toBeVisible();
  await expect(nodes).toHaveCount(2);

  await page.getByRole('button', { name: 'History', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Version history' });
  await expect(dialog.getByRole('listitem')).toHaveCount(2);
  await expect(dialog.getByRole('listitem').first()).toContainText('2 nodes, current version');
  await dialog.getByRole('button', { name: 'Put version 1 on the canvas' }).click();
  await expect(dialog).toBeHidden();
  await expect(nodes).toHaveCount(1);
  await expect(page.getByText('Version 1 is on the canvas. Select Save version to restore it, or Discard to go back.')).toBeVisible();
  await expect(page.getByText('Unsaved changes')).toBeVisible();

  await page.getByRole('button', { name: 'Discard' }).click();
  await expect(nodes).toHaveCount(2);
  await expect(page.getByText('Saved as v2')).toBeVisible();

  await page.getByRole('button', { name: 'History', exact: true }).click();
  await dialog.getByRole('button', { name: 'Put version 1 on the canvas' }).click();
  await page.getByRole('button', { name: 'Save version' }).click();
  await expect(page.getByText('Saved as v3')).toBeVisible();
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(dialog.getByRole('listitem')).toHaveCount(3);
  await expect(dialog.getByRole('listitem').first()).toContainText('1 node, current version');
});
