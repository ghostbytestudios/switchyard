import { expect, test, type Page } from '@playwright/test';

const at = (y: number) => ({ x: 0, y });

const limits = { packages: [], secrets: [], retries: 0, timeoutMs: 30_000, memoryMb: 256, writeState: {} };

const python = `def main(ctx):
    text = ctx["input"].get("text", "")
    print("counting")
    ctx.stream("Counted. ")
    ctx.usage(input_tokens=5, output_tokens=2)
    return {"words": len(text.split())}
`;

const typescript = `type Context = { nodes: Record<string, { output: { words: number } }> };

export async function main(ctx: Context) {
  const words: number = ctx.nodes.count.output.words;
  return { text: \`\${words} words\` };
}
`;

const workflow = (name: string) => ({
  format: 'switchyard.workflow/v1',
  name,
  sampleInput: { text: 'two words' },
  graph: {
    state: {},
    nodes: [
      { type: 'trigger', id: 'start', name: 'Start', position: at(0), config: { kind: 'manual' } },
      { type: 'code', id: 'count', name: 'Count the words', position: at(120), config: { language: 'python', code: python, ...limits } },
      { type: 'code', id: 'format', name: 'Write the answer', position: at(240), config: { language: 'typescript', code: typescript, ...limits } },
      { type: 'output', id: 'done', name: 'Done', position: at(360), config: { template: '{{ nodes.format.output.text }}' } },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 'count' },
      { id: 'e2', source: 'count', target: 'format' },
      { id: 'e3', source: 'format', target: 'done' },
    ],
  },
});

async function signUp(page: Page) {
  await page.goto('/login?mode=signup');
  await page.getByLabel('Name').fill('Cody Example');
  await page.getByLabel('Email address').fill(`code-${Date.now()}@example.test`);
  await page.getByLabel('Password').fill('correct horse battery');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/workflows$/);
}

test('a workflow runs Python and TypeScript code in the code runner', async ({ page }) => {
  const name = `Code ${Date.now()}`;
  await signUp(page);
  await page.getByLabel('Workflow file to import').setInputFiles({
    name: 'workflow.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(workflow(name))),
  });
  await expect(page).toHaveURL(/\/workflows\/[0-9a-f-]+$/);
  await expect(page.getByRole('heading', { name })).toBeVisible();
  await expect(page.getByText('Code, Python')).toBeVisible();
  await expect(page.getByText('Code, TypeScript')).toBeVisible();
  await expect(page.getByText('Engine ready')).toBeVisible();

  await page.getByRole('button', { name: 'Run workflow' }).click();
  await expect(page.getByText('Succeeded').first()).toBeVisible();
  await expect(page.getByText('Final output')).toBeVisible();
  await expect(page.getByText('2 words').first()).toBeVisible();
  await page.getByText('Events', { exact: true }).click();
  await expect(page.getByText('log: counting')).toBeVisible();
});

test('the builder adds a code node and shows its settings', async ({ page }) => {
  await signUp(page);
  await page.getByRole('button', { name: 'New workflow' }).click();
  const dialog = page.getByRole('dialog', { name: 'New workflow' });
  await dialog.getByLabel('Name').fill(`Code builder ${Date.now()}`);
  await dialog.getByRole('button', { name: 'Create workflow' }).click();
  await expect(page).toHaveURL(/\/workflows\/[0-9a-f-]+$/);

  await page.getByRole('button', { name: 'Code', exact: true }).click();
  await expect(page.getByLabel('Language')).toHaveValue('python');
  await expect(page.getByRole('textbox', { name: 'Code', exact: true })).toHaveValue(/def main\(ctx\):/);
  await page.getByLabel('Language').selectOption('typescript');
  await expect(page.getByRole('textbox', { name: 'Code', exact: true })).toHaveValue(/export async function main\(ctx: Context\)/);
  await page.getByLabel('Use this code as a tool').check();
  await expect(page.getByLabel('Tool name')).toHaveValue('my_tool');
  await expect(page.getByText('Tool my_tool, TypeScript')).toBeVisible();
});

test('the demo workspace has no code node', async ({ page }) => {
  await page.goto('/demo');
  await page.getByRole('button', { name: 'Enter the demo' }).click();
  await expect(page).toHaveURL(/\/workflows$/);
  await page.getByRole('link', { name: /Support ticket triage/ }).first().click();
  await expect(page.getByText('Engine ready')).toBeVisible();
  await page.getByRole('button', { name: 'Add node' }).click();
  await expect(page.getByRole('button', { name: 'HTTP request', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Agent', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Code', exact: true })).toHaveCount(0);
});
