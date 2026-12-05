import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { schema, type Db } from '@switchyard/db';
import { externalAllowed } from './connections';
import { ApiError, audit, isUuid, requireRole, tx, type Ctx } from './context';
import { startRun } from './runs';

export const webhookSchemes = ['hmac-sha256', 'stripe', 'standard'] as const;
export type WebhookScheme = (typeof webhookSchemes)[number];

export const WEBHOOK_DEFAULT_HEADER = 'X-Hub-Signature-256';
export const WEBHOOK_TOLERANCE_SECONDS = 300;
export const WEBHOOK_MAX_BODY_BYTES = 256 * 1024;
const WEBHOOK_LIMIT = 20;
const NAME_MAX = 60;
const SECRET_MIN = 16;
const SECRET_MAX = 200;
const TEXT_MAX = 20_000;
const HEADER = /^[A-Za-z0-9-]{1,80}$/;
const PASSED_HEADER = /^(content-type|user-agent|webhook-id|webhook-timestamp|x-[a-z0-9-]+)$/;
const BLOCKED_HEADER = /^(x-forwarded-.*|x-real-ip|x-nf-.*|x-vercel-.*|x-amz-.*|x-envoy-.*|x-request-start|x-api-key|x-auth-.*)$/;

export type WebhookInput = { name: string; workflowId: string; scheme: string; header?: string; secret?: string };

export type HeaderReader = { get(name: string): string | null; forEach(fn: (value: string, name: string) => void): void };

export type SignatureCheck = { ok: true } | { ok: false; reason: string };

function sealingKey(tenantId: string): Buffer {
  const secret = process.env.AUTH_SECRET?.trim();
  if (!secret) throw new ApiError(500, 'AUTH_SECRET is not set. Signed webhooks need it.');
  return Buffer.from(hkdfSync('sha256', secret, 'switchyard.webhooks.v1', tenantId, 32));
}

export function sealWebhookSecret(secret: string, tenantId: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sealingKey(tenantId), iv);
  cipher.setAAD(Buffer.from(tenantId));
  const text = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), text.toString('base64url'), cipher.getAuthTag().toString('base64url')].join('.');
}

export function openWebhookSecret(sealed: string, tenantId: string): string {
  const [version, iv, text, tag] = sealed.split('.');
  if (version !== 'v1' || !iv || !text || !tag) throw new Error('The stored webhook secret has an unknown format.');
  const decipher = createDecipheriv('aes-256-gcm', sealingKey(tenantId), Buffer.from(iv, 'base64url'));
  decipher.setAAD(Buffer.from(tenantId));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(text, 'base64url')), decipher.final()]).toString('utf8');
}

function same(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

function decodeDigest(value: string): Buffer | null {
  const text = value.trim();
  if (/^[0-9a-f]{64}$/i.test(text)) return Buffer.from(text, 'hex');
  if (/^[A-Za-z0-9+/_-]{43}=?$/.test(text)) return Buffer.from(text.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  return null;
}

function fresh(timestamp: string, nowMs: number): boolean {
  if (!/^\d{1,12}$/.test(timestamp)) return false;
  return Math.abs(nowMs / 1000 - Number(timestamp)) <= WEBHOOK_TOLERANCE_SECONDS;
}

export function verifyWebhookSignature(input: {
  scheme: WebhookScheme;
  header: string | null;
  secret: string;
  body: Buffer;
  headers: Pick<HeaderReader, 'get'>;
  nowMs?: number;
}): SignatureCheck {
  const nowMs = input.nowMs ?? Date.now();

  if (input.scheme === 'hmac-sha256') {
    const name = input.header ?? WEBHOOK_DEFAULT_HEADER;
    const sent = input.headers.get(name);
    if (!sent) return { ok: false, reason: `The header ${name} is missing.` };
    const digest = decodeDigest(sent.trim().replace(/^sha256=/i, ''));
    if (!digest) return { ok: false, reason: 'The signature is not a SHA-256 digest in hex or base64.' };
    const expected = createHmac('sha256', input.secret).update(input.body).digest();
    return same(digest, expected) ? { ok: true } : { ok: false, reason: 'The signature does not agree with the body.' };
  }

  if (input.scheme === 'stripe') {
    const sent = input.headers.get('stripe-signature');
    if (!sent) return { ok: false, reason: 'The header Stripe-Signature is missing.' };
    const parts = sent.split(',').map((part) => part.trim().split('=') as [string, string | undefined]);
    const timestamp = parts.find(([key]) => key === 't')?.[1] ?? '';
    if (!fresh(timestamp, nowMs)) return { ok: false, reason: 'The timestamp is missing or too old.' };
    const expected = createHmac('sha256', input.secret)
      .update(Buffer.concat([Buffer.from(`${timestamp}.`), input.body]))
      .digest();
    const ok = parts.some(([key, value]) => key === 'v1' && value !== undefined && /^[0-9a-f]{64}$/i.test(value) && same(Buffer.from(value, 'hex'), expected));
    return ok ? { ok: true } : { ok: false, reason: 'The signature does not agree with the body.' };
  }

  const id = input.headers.get('webhook-id');
  const timestamp = input.headers.get('webhook-timestamp') ?? '';
  const sent = input.headers.get('webhook-signature');
  if (!id || !sent) return { ok: false, reason: 'The headers webhook-id and webhook-signature are necessary.' };
  if (!fresh(timestamp, nowMs)) return { ok: false, reason: 'The timestamp is missing or too old.' };
  const key = input.secret.startsWith('whsec_') ? Buffer.from(input.secret.slice(6), 'base64') : Buffer.from(input.secret, 'utf8');
  const expected = createHmac('sha256', key)
    .update(Buffer.concat([Buffer.from(`${id}.${timestamp}.`), input.body]))
    .digest();
  const ok = sent
    .split(/\s+/)
    .map((part) => part.split(','))
    .some(([version, value]) => version === 'v1' && value !== undefined && same(Buffer.from(value, 'base64'), expected));
  return ok ? { ok: true } : { ok: false, reason: 'The signature does not agree with the body.' };
}

function passedHeaders(headers: HeaderReader, signatureHeader: string): Record<string, string> {
  const skip = signatureHeader.toLowerCase();
  const out: Record<string, string> = {};
  headers.forEach((value, name) => {
    const key = name.toLowerCase();
    if (key === skip || key === 'stripe-signature' || key === 'webhook-signature') return;
    if (!PASSED_HEADER.test(key) || BLOCKED_HEADER.test(key)) return;
    out[key] = value.slice(0, 1000);
  });
  return out;
}

export async function listWebhooks(ctx: Ctx) {
  requireRole(ctx, 'read');
  return tx(ctx, (t) =>
    t
      .select({
        id: schema.webhooks.id,
        name: schema.webhooks.name,
        scheme: schema.webhooks.scheme,
        header: schema.webhooks.header,
        workflowId: schema.webhooks.workflowId,
        workflowName: schema.workflows.name,
        createdAt: schema.webhooks.createdAt,
        lastUsedAt: schema.webhooks.lastUsedAt,
      })
      .from(schema.webhooks)
      .innerJoin(schema.workflows, eq(schema.workflows.id, schema.webhooks.workflowId))
      .orderBy(desc(schema.webhooks.createdAt)),
  );
}

export async function createWebhook(ctx: Ctx, input: WebhookInput) {
  requireRole(ctx, 'manage');
  const name = String(input.name ?? '').trim();
  if (!name) throw new ApiError(400, 'A webhook needs a name.');
  if (name.length > NAME_MAX) throw new ApiError(400, `The name of a webhook has a maximum of ${NAME_MAX} characters.`);
  const scheme = webhookSchemes.find((item) => item === input.scheme);
  if (!scheme) throw new ApiError(400, `The scheme must be one of: ${webhookSchemes.join(', ')}.`);
  if (!isUuid(String(input.workflowId ?? ''))) throw new ApiError(400, 'Select the workflow that the webhook starts.');
  const typedHeader = String(input.header ?? '').trim();
  if (scheme === 'hmac-sha256' && typedHeader && !HEADER.test(typedHeader)) throw new ApiError(400, 'The header name can have letters, digits and hyphens.');
  const header = scheme === 'hmac-sha256' ? typedHeader || WEBHOOK_DEFAULT_HEADER : null;
  const typedSecret = String(input.secret ?? '').trim();
  const generated = typedSecret ? undefined : `whsec_${randomBytes(24).toString('base64')}`;
  const secret = typedSecret || generated!;
  if (secret.length < SECRET_MIN) throw new ApiError(400, `A signing secret needs ${SECRET_MIN} characters or more. Keep the field empty to get a new secret.`);
  if (secret.length > SECRET_MAX) throw new ApiError(400, `A signing secret has a maximum of ${SECRET_MAX} characters.`);

  const id = await tx(ctx, async (t) => {
    if (!(await externalAllowed(t, ctx))) {
      throw new ApiError(403, 'Signed webhooks are off in the demo workspace. Sign in to use them in your own workspace.');
    }
    const [workflow] = await t.select({ id: schema.workflows.id }).from(schema.workflows).where(eq(schema.workflows.id, input.workflowId));
    if (!workflow) throw new ApiError(404, 'Workflow not found.');
    const current = await t.select({ id: schema.webhooks.id }).from(schema.webhooks);
    if (current.length >= WEBHOOK_LIMIT) throw new ApiError(409, `A workspace can have ${WEBHOOK_LIMIT} signed webhooks. Delete a webhook that you do not use.`);
    const [row] = await t
      .insert(schema.webhooks)
      .values({ tenantId: ctx.tenantId, workflowId: workflow.id, name, scheme, header, secret: sealWebhookSecret(secret, ctx.tenantId), createdBy: ctx.userId })
      .returning({ id: schema.webhooks.id });
    await audit(t, ctx, 'webhook.created', row!.id, { name, scheme, workflowId: workflow.id });
    return row!.id;
  });
  return { id, secret: generated };
}

export async function deleteWebhook(ctx: Ctx, id: string) {
  requireRole(ctx, 'manage');
  if (!isUuid(id)) throw new ApiError(404, 'No webhook has that id.');
  return tx(ctx, async (t) => {
    const deleted = await t
      .delete(schema.webhooks)
      .where(and(eq(schema.webhooks.tenantId, ctx.tenantId), eq(schema.webhooks.id, id)))
      .returning({ name: schema.webhooks.name });
    if (deleted.length === 0) throw new ApiError(404, 'No webhook has that id.');
    await audit(t, ctx, 'webhook.removed', id, { name: deleted[0]!.name });
  });
}

const refused = () => new ApiError(401, 'The webhook address or the signature is not correct.');

export async function receiveWebhook(db: Db, id: string, body: Buffer, headers: HeaderReader, nowMs = Date.now()) {
  if (body.length > WEBHOOK_MAX_BODY_BYTES) throw new ApiError(413, 'The request body is larger than 256 KB.');
  if (!isUuid(id)) throw refused();
  const [hook] = await db.select().from(schema.webhooks).where(eq(schema.webhooks.id, id));
  if (!hook) throw refused();
  const secret = openWebhookSecret(hook.secret, hook.tenantId);
  const check = verifyWebhookSignature({ scheme: hook.scheme, header: hook.header, secret, body, headers, nowMs });
  if (!check.ok) throw refused();

  const raw = body.toString('utf8');
  let parsed: unknown = null;
  try {
    parsed = raw.trim() ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }
  const ctx: Ctx = { db, tenantId: hook.tenantId, userId: null, role: 'editor', via: 'webhook' };
  const run = await startRun(ctx, hook.workflowId, {
    input: {
      text: raw.length <= TEXT_MAX ? raw : '',
      body: parsed,
      headers: passedHeaders(headers, hook.header ?? ''),
      webhook: hook.name,
    },
  });
  await tx(ctx, (t) => t.update(schema.webhooks).set({ lastUsedAt: new Date(nowMs) }).where(eq(schema.webhooks.id, hook.id)));
  return { id: run.id };
}
