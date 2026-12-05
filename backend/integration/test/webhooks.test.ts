import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  createWebhook,
  ctxFor,
  deleteWebhook,
  listWebhooks,
  openWebhookSecret,
  provisionUser,
  receiveWebhook,
  sealWebhookSecret,
  sessionFor,
  verifyWebhookSignature,
  type Ctx,
} from '@switchyard/api';
import { workflowGraph } from '@switchyard/shared';
import { createDb, schema, withTenant } from '@switchyard/db';

process.env.AUTH_SECRET ||= 'switchyard-test-only-auth-secret-value';

const SECRET = 'a-signing-secret-of-the-sender';
const NOW = 1_800_000_000_000;
const body = Buffer.from(JSON.stringify({ action: 'opened', issue: { number: 42 } }));
const hex = (secret: string | Buffer, data: string | Buffer) => createHmac('sha256', secret).update(data).digest('hex');
const base64 = (secret: string | Buffer, data: string | Buffer) => createHmac('sha256', secret).update(data).digest('base64');
const seconds = (ms: number) => String(Math.floor(ms / 1000));

describe('webhook signatures', () => {
  const check = (scheme: 'hmac-sha256' | 'stripe' | 'standard', headers: Record<string, string>, extra: { header?: string | null; secret?: string; body?: Buffer } = {}) =>
    verifyWebhookSignature({ scheme, header: extra.header ?? null, secret: extra.secret ?? SECRET, body: extra.body ?? body, headers: new Headers(headers), nowMs: NOW });

  it('accepts an HMAC SHA-256 signature as hex, with a prefix and as base64', () => {
    expect(check('hmac-sha256', { 'X-Hub-Signature-256': `sha256=${hex(SECRET, body)}` })).toEqual({ ok: true });
    expect(check('hmac-sha256', { 'x-hub-signature-256': hex(SECRET, body).toUpperCase() })).toEqual({ ok: true });
    expect(check('hmac-sha256', { 'X-Signature': base64(SECRET, body) }, { header: 'X-Signature' })).toEqual({ ok: true });
  });

  it('refuses an HMAC signature that is missing, malformed, for a different body or from a different secret', () => {
    expect(check('hmac-sha256', {})).toMatchObject({ ok: false, reason: expect.stringMatching(/missing/) });
    expect(check('hmac-sha256', { 'X-Hub-Signature-256': 'sha256=abc' })).toMatchObject({ ok: false, reason: expect.stringMatching(/digest/) });
    expect(check('hmac-sha256', { 'X-Hub-Signature-256': `sha256=${hex(SECRET, body)}` }, { body: Buffer.from('{}') })).toMatchObject({ ok: false });
    expect(check('hmac-sha256', { 'X-Hub-Signature-256': `sha256=${hex('a-different-secret-value', body)}` })).toMatchObject({ ok: false });
    expect(check('hmac-sha256', { 'X-Hub-Signature-256': `sha256=${hex(SECRET, body)}` }, { header: 'X-Signature' })).toMatchObject({ ok: false });
  });

  it('accepts a Stripe signature and refuses an old timestamp', () => {
    const t = seconds(NOW - 60_000);
    const signature = hex(SECRET, `${t}.${body.toString()}`);
    expect(check('stripe', { 'Stripe-Signature': `t=${t},v1=${signature}` })).toEqual({ ok: true });
    expect(check('stripe', { 'Stripe-Signature': `t=${t},v1=${'0'.repeat(64)},v1=${signature},v0=x` })).toEqual({ ok: true });
    expect(check('stripe', { 'Stripe-Signature': `t=${t},v1=${hex(SECRET, body)}` })).toMatchObject({ ok: false });
    const old = seconds(NOW - 301_000);
    expect(check('stripe', { 'Stripe-Signature': `t=${old},v1=${hex(SECRET, `${old}.${body.toString()}`)}` })).toMatchObject({ ok: false, reason: expect.stringMatching(/timestamp/) });
    expect(check('stripe', { 'Stripe-Signature': `v1=${signature}` })).toMatchObject({ ok: false });
    expect(check('stripe', {})).toMatchObject({ ok: false });
  });

  it('accepts a Standard Webhooks signature with a whsec secret and refuses an old timestamp', () => {
    const key = Buffer.from('standard-webhooks-key-bytes-000');
    const secret = `whsec_${key.toString('base64')}`;
    const t = seconds(NOW + 30_000);
    const signature = base64(key, `msg_1.${t}.${body.toString()}`);
    const headers = { 'webhook-id': 'msg_1', 'webhook-timestamp': t, 'webhook-signature': `v1,${signature}` };
    expect(check('standard', headers, { secret })).toEqual({ ok: true });
    expect(check('standard', { ...headers, 'webhook-signature': `v1,AAAA v1,${signature}` }, { secret })).toEqual({ ok: true });
    expect(check('standard', { ...headers, 'webhook-id': 'msg_2' }, { secret })).toMatchObject({ ok: false });
    expect(check('standard', headers, { secret: SECRET })).toMatchObject({ ok: false });
    expect(check('standard', { ...headers, 'webhook-timestamp': seconds(NOW - 400_000) }, { secret })).toMatchObject({ ok: false, reason: expect.stringMatching(/timestamp/) });
    expect(check('standard', { 'webhook-timestamp': t, 'webhook-signature': `v1,${signature}` }, { secret })).toMatchObject({ ok: false });
  });

  it('seals a secret for one workspace only', () => {
    const sealed = sealWebhookSecret(SECRET, 'tenant-a');
    expect(sealed).not.toContain(SECRET);
    expect(sealed).not.toBe(sealWebhookSecret(SECRET, 'tenant-a'));
    expect(openWebhookSecret(sealed, 'tenant-a')).toBe(SECRET);
    expect(() => openWebhookSecret(sealed, 'tenant-b')).toThrow();
    expect(() => openWebhookSecret('v2.x.y.z', 'tenant-a')).toThrow(/format/);
  });
});

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('signed webhooks against Postgres', () => {
  const { db, pool } = createDb(url);
  let owner: Ctx;
  let other: Ctx;
  let demo: Ctx;
  let workflowId: string;

  const echoGraph = workflowGraph.parse({
    state: {},
    nodes: [
      { type: 'trigger', id: 'start', name: 'Start', position: { x: 0, y: 0 }, config: { kind: 'webhook' } },
      { type: 'output', id: 'done', name: 'Done', position: { x: 0, y: 120 }, config: { template: 'Echo: {{ $input.text }}' } },
    ],
    edges: [{ id: 'e1', source: 'start', target: 'done' }],
  });

  const signed = (data: Buffer) => new Headers({ 'X-Hub-Signature-256': `sha256=${hex(SECRET, data)}`, 'X-GitHub-Event': 'issues', 'Content-Type': 'application/json', Cookie: 'a=b', 'X-Forwarded-For': '10.0.0.1' });

  beforeAll(async () => {
    const stamp = Date.now();
    await provisionUser(db, { email: `hooks-${stamp}@example.com`, name: 'Hook Person' });
    await provisionUser(db, { email: `hooks-other-${stamp}@example.com`, name: 'Other Person' });
    owner = ctxFor(db, await sessionFor(db, `hooks-${stamp}@example.com`));
    other = ctxFor(db, await sessionFor(db, `hooks-other-${stamp}@example.com`));
    demo = ctxFor(db, await sessionFor(db, 'demo@switchyard.dev', 'acme'));
    workflowId = await withTenant(db, owner.tenantId, async (t) => {
      const [wf] = await t.insert(schema.workflows).values({ tenantId: owner.tenantId, name: 'Issue echo', sampleInput: { text: '' } }).returning();
      await t.insert(schema.workflowVersions).values({ tenantId: owner.tenantId, workflowId: wf!.id, version: 1, graph: echoGraph });
      return wf!.id;
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  it('stores the secret encrypted and lists a webhook without it', async () => {
    const made = await createWebhook(owner, { name: 'GitHub issues', workflowId, scheme: 'hmac-sha256', secret: SECRET });
    expect(made.secret).toBeUndefined();
    const listed = await listWebhooks(owner);
    expect(listed).toEqual([expect.objectContaining({ id: made.id, name: 'GitHub issues', scheme: 'hmac-sha256', header: 'X-Hub-Signature-256', workflowName: 'Issue echo', lastUsedAt: null })]);
    expect(JSON.stringify(listed)).not.toContain(SECRET);
    const [row] = await withTenant(db, owner.tenantId, (t) => t.select().from(schema.webhooks).where(eq(schema.webhooks.id, made.id)));
    expect(row!.secret).not.toContain(SECRET);
    expect(row!.secret.startsWith('v1.')).toBe(true);
    expect(await listWebhooks(other)).toEqual([]);
    await deleteWebhook(owner, made.id);
  });

  it('makes a secret when the owner gives none, and shows it one time', async () => {
    const made = await createWebhook(owner, { name: 'Made secret', workflowId, scheme: 'standard' });
    expect(made.secret).toMatch(/^whsec_[A-Za-z0-9+/]{32}$/);
    expect((await listWebhooks(owner)).find((hook) => hook.id === made.id)).toMatchObject({ scheme: 'standard', header: null });
    await deleteWebhook(owner, made.id);
  });

  it('refuses input that is not correct', async () => {
    await expect(createWebhook(owner, { name: ' ', workflowId, scheme: 'stripe', secret: SECRET })).rejects.toMatchObject({ status: 400 });
    await expect(createWebhook(owner, { name: 'x', workflowId, scheme: 'md5', secret: SECRET })).rejects.toMatchObject({ status: 400 });
    await expect(createWebhook(owner, { name: 'x', workflowId, scheme: 'stripe', secret: 'short' })).rejects.toMatchObject({ status: 400 });
    await expect(createWebhook(owner, { name: 'x', workflowId, scheme: 'hmac-sha256', header: 'Bad Header', secret: SECRET })).rejects.toMatchObject({ status: 400 });
    await expect(createWebhook(owner, { name: 'x', workflowId: 'abc', scheme: 'stripe', secret: SECRET })).rejects.toMatchObject({ status: 400 });
    await expect(createWebhook(other, { name: 'x', workflowId, scheme: 'stripe', secret: SECRET })).rejects.toMatchObject({ status: 404 });
    await expect(deleteWebhook(owner, 'abc')).rejects.toMatchObject({ status: 404 });
  });

  it('keeps signed webhooks off in the demo workspace unless the environment turns them on', async () => {
    const before = process.env.SWITCHYARD_DEMO_EXTERNAL;
    try {
      delete process.env.SWITCHYARD_DEMO_EXTERNAL;
      const [wf] = await withTenant(db, demo.tenantId, (t) => t.select({ id: schema.workflows.id }).from(schema.workflows).limit(1));
      await expect(createWebhook(demo, { name: 'Demo', workflowId: wf!.id, scheme: 'stripe', secret: SECRET })).rejects.toMatchObject({ status: 403 });
    } finally {
      if (before !== undefined) process.env.SWITCHYARD_DEMO_EXTERNAL = before;
    }
  });

  it('starts a run from a request with a correct signature and gives the request to the workflow', async () => {
    const made = await createWebhook(owner, { name: 'GitHub issues', workflowId, scheme: 'hmac-sha256', secret: SECRET });
    const run = await receiveWebhook(db, made.id, body, signed(body));
    const [row] = await withTenant(db, owner.tenantId, (t) => t.select().from(schema.runs).where(eq(schema.runs.id, run.id)));
    expect(row).toMatchObject({ workflowId, status: 'queued', createdBy: null });
    expect(row!.input).toEqual({
      text: body.toString(),
      body: { action: 'opened', issue: { number: 42 } },
      headers: { 'content-type': 'application/json', 'x-github-event': 'issues' },
      webhook: 'GitHub issues',
    });
    expect((await listWebhooks(owner)).find((hook) => hook.id === made.id)!.lastUsedAt).toBeInstanceOf(Date);

    const text = Buffer.from('plain text');
    const second = await receiveWebhook(db, made.id, text, signed(text));
    const [plain] = await withTenant(db, owner.tenantId, (t) => t.select().from(schema.runs).where(eq(schema.runs.id, second.id)));
    expect(plain!.input).toMatchObject({ text: 'plain text', body: null });
    await deleteWebhook(owner, made.id);
  });

  it('gives the same 401 for an incorrect signature, an unknown address and a deleted webhook, and starts no run', async () => {
    const made = await createWebhook(owner, { name: 'Refuse', workflowId, scheme: 'hmac-sha256', secret: SECRET });
    const count = async () => (await withTenant(db, owner.tenantId, (t) => t.select({ id: schema.runs.id }).from(schema.runs))).length;
    const before = await count();
    const refusal = { status: 401, message: 'The webhook address or the signature is not correct.' };
    await expect(receiveWebhook(db, made.id, body, new Headers({ 'X-Hub-Signature-256': `sha256=${hex('a-different-secret-value', body)}` }))).rejects.toMatchObject(refusal);
    await expect(receiveWebhook(db, made.id, Buffer.from('{"changed":true}'), signed(body))).rejects.toMatchObject(refusal);
    await expect(receiveWebhook(db, made.id, body, new Headers())).rejects.toMatchObject(refusal);
    await expect(receiveWebhook(db, '00000000-0000-4000-8000-000000000000', body, signed(body))).rejects.toMatchObject(refusal);
    await expect(receiveWebhook(db, 'abc', body, signed(body))).rejects.toMatchObject(refusal);
    await expect(receiveWebhook(db, made.id, Buffer.alloc(256 * 1024 + 1), signed(body))).rejects.toMatchObject({ status: 413 });
    await deleteWebhook(owner, made.id);
    await expect(receiveWebhook(db, made.id, body, signed(body))).rejects.toMatchObject(refusal);
    expect(await count()).toBe(before);
  });
});
