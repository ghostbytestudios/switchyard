import { execFile } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test, type Page } from '@playwright/test';
import { Switchyard, SwitchyardError } from '../../sdk/typescript/src/index';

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
  await page.getByLabel('Name', { exact: true }).fill(name);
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

const at = (y: number) => ({ x: 0, y });

const approvalWorkflow = (name: string) => ({
  format: 'switchyard.workflow/v1',
  name,
  sampleInput: { text: 'sample' },
  graph: {
    state: {},
    nodes: [
      { type: 'trigger', id: 'start', name: 'Start', position: at(0), config: { kind: 'webhook' } },
      { type: 'approval', id: 'check', name: 'Check the request', position: at(120), config: { message: 'Is this request correct?', role: 'approver', maxRevisions: 0 } },
      { type: 'output', id: 'done', name: 'Done', position: at(240), config: { template: 'Approved: {{ $input.text }}' } },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 'check' },
      { id: 'e2', source: 'check', target: 'done' },
    ],
  },
});

async function importWorkflow(page: Page, file: unknown) {
  await page.getByLabel('Workflow file to import').setInputFiles({
    name: 'workflow.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(file)),
  });
  await expect(page).toHaveURL(/\/workflows\/[0-9a-f-]+$/);
  await expect(page.getByText('Engine ready')).toBeVisible();
}

test('other software starts a run with an API key, answers the approval and reads the output', async ({ page, request }) => {
  const name = `API ${Date.now()}`;
  await signUp(page);
  await importWorkflow(page, approvalWorkflow(name));
  const key = await makeKey(page, 'Browser test');
  const headers = { authorization: `Bearer ${key}` };

  const refused = await request.get('/api/v1/workflows');
  expect(refused.status()).toBe(401);
  expect(await refused.json()).toEqual({ error: { code: 'unauthorized', message: expect.any(String) } });

  const listed = await request.get('/api/v1/workflows', { headers });
  expect(listed.status()).toBe(200);
  const { workflows } = (await listed.json()) as { workflows: { id: string; name: string }[] };
  expect(workflows).toEqual([expect.objectContaining({ name, version: 1 })]);
  const workflowId = workflows[0]!.id;

  const started = await request.post(`/api/v1/workflows/${workflowId}/runs`, { headers, data: { input: 'Ship it' } });
  expect(started.status()).toBe(202);
  const run = (await started.json()) as { id: string; status: string };
  expect(run.status).toBe('queued');

  const read = async () => (await (await request.get(`/api/v1/runs/${run.id}`, { headers })).json()) as { status: string; approvals: { nodeId: string; name: string; message: string }[]; output: unknown };
  await expect.poll(async () => (await read()).status).toBe('waiting');
  expect((await read()).approvals).toEqual([{ nodeId: 'check', name: 'Check the request', message: 'Is this request correct?' }]);

  const page1 = (await (await request.get(`/api/v1/runs/${run.id}/events`, { headers })).json()) as { events: { type: string }[]; next: number; done: boolean };
  expect(page1.events.length).toBeGreaterThan(0);
  expect(page1.done).toBe(false);

  const decided = await request.post(`/api/v1/runs/${run.id}/approvals`, { headers, data: { nodeId: 'check', decision: 'approved', comment: 'Good' } });
  expect(decided.status()).toBe(200);
  await expect.poll(async () => (await read()).status).toBe('succeeded');
  expect(JSON.stringify((await read()).output)).toContain('Approved: Ship it');

  const stream = await request.get(`/api/v1/runs/${run.id}/events?stream=1`, { headers });
  expect(stream.headers()['content-type']).toContain('text/event-stream');
  const text = await stream.text();
  expect(text).toContain('"type":"run.completed"');
  expect(text).toContain('"status":"succeeded"');

  const runs = (await (await request.get(`/api/v1/workflows/${workflowId}/runs?limit=5`, { headers })).json()) as { runs: { id: string }[] };
  expect(runs.runs.map((item) => item.id)).toEqual([run.id]);

  const second = (await (await request.post(`/api/v1/workflows/${workflowId}/runs`, { headers, data: {} })).json()) as { id: string };
  const cancelled = await request.post(`/api/v1/runs/${second.id}/cancel`, { headers });
  expect(cancelled.status()).toBe(200);
  expect(await cancelled.json()).toMatchObject({ id: second.id, status: 'cancelled' });
  const again = await request.post(`/api/v1/runs/${second.id}/cancel`, { headers });
  expect(again.status()).toBe(409);
  expect(await again.json()).toMatchObject({ error: { code: 'conflict' } });

  const missing = await request.get('/api/v1/runs/00000000-0000-4000-8000-000000000000', { headers });
  expect(missing.status()).toBe(404);
  expect(await missing.json()).toEqual({ error: { code: 'not_found', message: 'Run not found.' } });
  const bad = await request.post(`/api/v1/workflows/${workflowId}/runs`, { headers, data: 'not json', failOnStatusCode: false });
  expect(bad.status()).toBe(400);

  await page.getByRole('listitem').filter({ hasText: 'Browser test' }).getByRole('button', { name: 'Revoke' }).click();
  await expect(page.getByText('No API keys yet.')).toBeVisible();
  expect((await request.get('/api/v1/workflows', { headers })).status()).toBe(401);
});

const directWorkflow = (name: string) => ({
  format: 'switchyard.workflow/v1',
  name,
  sampleInput: { text: 'sample' },
  graph: {
    state: {},
    nodes: [
      { type: 'trigger', id: 'start', name: 'Start', position: at(0), config: { kind: 'webhook' } },
      { type: 'output', id: 'done', name: 'Done', position: at(120), config: { template: 'Echo: {{ $input.text }}' } },
    ],
    edges: [{ id: 'e1', source: 'start', target: 'done' }],
  },
});

test('one request starts a run and returns the output', async ({ page, request }) => {
  await signUp(page);
  await importWorkflow(page, directWorkflow(`Wait ${Date.now()}`));
  await page.goto('/workflows');
  await importWorkflow(page, approvalWorkflow(`Wait approval ${Date.now()}`));
  const key = await makeKey(page, 'Wait test');
  const headers = { authorization: `Bearer ${key}` };
  const { workflows } = (await (await request.get('/api/v1/workflows', { headers })).json()) as { workflows: { id: string; name: string }[] };
  const direct = workflows.find((item) => /^Wait \d/.test(item.name))!.id;
  const approval = workflows.find((item) => item.name.startsWith('Wait approval'))!.id;

  const done = await request.post(`/api/v1/workflows/${direct}/runs`, { headers, data: { input: { text: 'hello' }, wait: 15 } });
  expect(done.status()).toBe(200);
  const run = (await done.json()) as { id: string; status: string; output: unknown; finishedAt: string | null };
  expect(run.status).toBe('succeeded');
  expect(JSON.stringify(run.output)).toContain('Echo: hello');
  expect(run.finishedAt).toBeTruthy();

  const again = await request.get(`/api/v1/runs/${run.id}?wait=15`, { headers });
  expect(await again.json()).toMatchObject({ id: run.id, status: 'succeeded' });

  const stopped = await request.post(`/api/v1/workflows/${approval}/runs`, { headers, data: { input: 'Check me', wait: 15 } });
  expect(stopped.status()).toBe(200);
  expect(await stopped.json()).toMatchObject({ status: 'waiting', approvals: [{ nodeId: 'check' }] });

  const refused = await request.post(`/api/v1/workflows/${direct}/runs`, { headers, data: { wait: 900 } });
  expect(refused.status()).toBe(400);
  expect((await request.get(`/api/v1/runs/${run.id}?wait=soon`, { headers })).status()).toBe(400);
});

test('the TypeScript client runs a workflow, answers an approval and streams the events', async ({ page, baseURL }) => {
  await signUp(page);
  await importWorkflow(page, approvalWorkflow(`Client ${Date.now()}`));
  const key = await makeKey(page, 'TypeScript client');
  const client = new Switchyard({ baseUrl: baseURL!, apiKey: key, pollSeconds: 5 });

  const [workflow] = await client.listWorkflows();
  const waiting = await client.run(workflow!.id, 'From the client', { timeoutMs: 30_000 });
  expect(waiting.status).toBe('waiting');
  expect(waiting.approvals).toEqual([{ nodeId: 'check', name: 'Check the request', message: 'Is this request correct?' }]);

  await client.approve(waiting.id, 'check', 'Good');
  const types: string[] = [];
  for await (const event of client.streamEvents(waiting.id)) types.push(event.type);
  expect(types[0]).toBe('run.started');
  expect(types.at(-1)).toBe('run.completed');
  expect(types).toContain('node.waiting');

  const done = await client.waitForRun(waiting.id, { timeoutMs: 30_000 });
  expect(done.status).toBe('succeeded');
  expect(JSON.stringify(done.output)).toContain('Approved: From the client');
  expect((await client.listRuns(workflow!.id)).map((item) => item.id)).toEqual([waiting.id]);

  const error = await client.cancelRun(waiting.id).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(SwitchyardError);
  expect(error).toMatchObject({ status: 409, code: 'conflict' });
  await expect(new Switchyard({ baseUrl: baseURL!, apiKey: 'sy_wrong' }).listWorkflows()).rejects.toMatchObject({ status: 401, code: 'unauthorized' });
});

const pythonScript = `
import json, os
from switchyard_client import Switchyard, SwitchyardError

client = Switchyard(os.environ["SWITCHYARD_URL"], os.environ["SWITCHYARD_API_KEY"], poll_seconds=5)
workflow = client.list_workflows()[0]
waiting = client.run(workflow["id"], "From Python", timeout=30)
client.approve(waiting["id"], waiting["approvals"][0]["nodeId"], "Good")
types = [event["type"] for event in client.stream_events(waiting["id"])]
done = client.wait_for_run(waiting["id"], timeout=30)
try:
    client.cancel_run(waiting["id"])
    refused = None
except SwitchyardError as error:
    refused = [error.status, error.code]
print(json.dumps({"waiting": waiting["status"], "approvals": waiting["approvals"], "types": types, "done": done, "refused": refused}))
`;

test('the Python client runs a workflow, answers an approval and streams the events', async ({ page, baseURL }) => {
  await signUp(page);
  await importWorkflow(page, approvalWorkflow(`Python ${Date.now()}`));
  const key = await makeKey(page, 'Python client');

  const { stdout } = await promisify(execFile)('python3', ['-c', pythonScript], {
    env: {
      ...process.env,
      PYTHONPATH: fileURLToPath(new URL('../../sdk/python', import.meta.url)),
      PYTHONDONTWRITEBYTECODE: '1',
      SWITCHYARD_URL: baseURL!,
      SWITCHYARD_API_KEY: key,
    },
    timeout: 60_000,
  });
  const result = JSON.parse(stdout) as { waiting: string; approvals: unknown[]; types: string[]; done: { status: string; output: unknown }; refused: unknown };
  expect(result.waiting).toBe('waiting');
  expect(result.approvals).toEqual([{ nodeId: 'check', name: 'Check the request', message: 'Is this request correct?' }]);
  expect(result.types[0]).toBe('run.started');
  expect(result.types.at(-1)).toBe('run.completed');
  expect(result.done.status).toBe('succeeded');
  expect(JSON.stringify(result.done.output)).toContain('Approved: From Python');
  expect(result.refused).toEqual([409, 'conflict']);
});

test('the API reference and the OpenAPI document open with no sign-in', async ({ page, request, baseURL }) => {
  const res = await request.get('/api/v1/openapi.json');
  expect(res.status()).toBe(200);
  const document = (await res.json()) as { openapi: string; servers: { url: string }[]; paths: Record<string, unknown> };
  expect(document.openapi).toBe('3.1.0');
  expect(document.servers[0]!.url).toBe(`${baseURL}/api/v1`);
  expect(Object.keys(document.paths)).toContain('/workflows/{workflowId}/runs');

  await page.goto('/docs/api');
  await expect(page.getByRole('heading', { name: 'Switchyard API', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Start a run', level: 3, exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Answer an approval', level: 3 })).toBeVisible();
  await expect(page.getByText(`curl -X POST "${baseURL}/api/v1/workflows/`).first()).toBeVisible();
  await page.getByRole('navigation', { name: 'Operations' }).getByRole('link', { name: /Cancel a run/ }).click();
  await expect(page).toHaveURL(/#cancelRun$/);
});

test('a signed webhook starts a run only for a request with a correct signature', async ({ page, request }) => {
  await signUp(page);
  await importWorkflow(page, directWorkflow(`Hook ${Date.now()}`));
  const key = await makeKey(page, 'Read the runs');
  const headers = { authorization: `Bearer ${key}` };
  const secret = 'a-signing-secret-from-the-sender';

  await page.getByLabel('Webhook name').fill('GitHub issues');
  await page.getByLabel('Signing secret').fill(secret);
  await page.getByRole('button', { name: 'Add webhook' }).click();
  const address = (await page.getByTestId('new-webhook-address').textContent()) ?? '';
  expect(address).toMatch(/\/api\/v1\/hooks\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('new-webhook-secret')).toHaveCount(0);
  await expect(page.getByRole('listitem').filter({ hasText: 'GitHub issues' })).toContainText('No request yet');

  const body = JSON.stringify({ action: 'opened', issue: { number: 42 } });
  const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
  const send = (sig: string, data = body) =>
    request.post(address, { headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig, 'x-github-event': 'issues' }, data });

  const wrong = await send(`sha256=${createHmac('sha256', 'a-different-secret-value').update(body).digest('hex')}`);
  expect(wrong.status()).toBe(401);
  expect(await wrong.json()).toEqual({ error: { code: 'unauthorized', message: 'The webhook address or the signature is not correct.' } });
  expect((await send(signature, '{"action":"changed"}')).status()).toBe(401);

  const accepted = await send(signature);
  expect(accepted.status()).toBe(202);
  const { id } = (await accepted.json()) as { id: string };
  const run = (await (await request.get(`/api/v1/runs/${id}?wait=15`, { headers })).json()) as { status: string; input: Record<string, unknown>; output: unknown };
  expect(run.status).toBe('succeeded');
  expect(run.input).toMatchObject({ body: { action: 'opened', issue: { number: 42 } }, webhook: 'GitHub issues', headers: { 'x-github-event': 'issues' } });
  expect(run.input.headers).not.toHaveProperty('x-hub-signature-256');
  expect(JSON.stringify(run.output)).toContain('Echo: ');

  await page.getByLabel('Webhook name').fill('Payments');
  await page.getByLabel('Signature', { exact: true }).selectOption('stripe');
  await expect(page.getByLabel('Signature header')).toHaveCount(0);
  await page.getByRole('button', { name: 'Add webhook' }).click();
  const made = (await page.getByTestId('new-webhook-secret').textContent()) ?? '';
  expect(made).toMatch(/^whsec_/);
  const stripeAddress = (await page.getByTestId('new-webhook-address').textContent()) ?? '';
  const t = Math.floor(Date.now() / 1000);
  const stripe = await request.post(stripeAddress, {
    headers: { 'content-type': 'application/json', 'stripe-signature': `t=${t},v1=${createHmac('sha256', made).update(`${t}.${body}`).digest('hex')}` },
    data: body,
  });
  expect(stripe.status()).toBe(202);

  await page.reload();
  const row = page.getByRole('listitem').filter({ hasText: 'GitHub issues' });
  await expect(row).toContainText('Last request');
  await row.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'GitHub issues' })).toHaveCount(0);
  expect((await send(signature)).status()).toBe(401);
});
