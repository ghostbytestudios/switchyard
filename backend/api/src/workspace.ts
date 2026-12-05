import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { schema, type Db, type TenantTx } from '@switchyard/db';
import { loadPublicKey, maskKey, seal } from '@switchyard/keyvault';
import { modelProvider } from '@switchyard/shared';
import { externalAllowed } from './connections';
import { ApiError, audit, isUuid, requireRole, tx, type Ctx } from './context';
import { startRun } from './runs';

export async function listVariables(ctx: Ctx) {
  requireRole(ctx, 'read');
  return tx(ctx, (t) => t.select({ key: schema.variables.key, value: schema.variables.value }).from(schema.variables));
}

export async function setVariable(ctx: Ctx, key: string, value: string) {
  requireRole(ctx, 'edit');
  if (!/^[a-z][a-z0-9_]{0,39}$/.test(key)) throw new ApiError(400, 'Use lowercase letters, digits and _ for variable names.');
  return tx(ctx, async (t) => {
    await t
      .insert(schema.variables)
      .values({ tenantId: ctx.tenantId, key, value })
      .onConflictDoUpdate({ target: [schema.variables.tenantId, schema.variables.key], set: { value } });
    await audit(t, ctx, 'variable.set', key);
  });
}

export async function deleteVariable(ctx: Ctx, key: string) {
  requireRole(ctx, 'edit');
  return tx(ctx, async (t) => {
    const deleted = await t
      .delete(schema.variables)
      .where(and(eq(schema.variables.tenantId, ctx.tenantId), eq(schema.variables.key, key)))
      .returning({ key: schema.variables.key });
    if (deleted.length === 0) throw new ApiError(404, 'No variable has that name.');
    await audit(t, ctx, 'variable.deleted', key);
  });
}

export type ProviderKeyOptions = { model?: string; baseUrl?: string };

export async function saveProviderKey(
  ctx: Ctx,
  provider: string,
  label: string,
  apiKey: string,
  options: ProviderKeyOptions = {},
) {
  requireRole(ctx, 'manage');
  const info = modelProvider(provider);
  if (!info) throw new ApiError(400, `No model provider has the id "${provider}".`);
  const publicKey = process.env.KEYVAULT_PUBLIC_KEY;
  if (!publicKey) throw new ApiError(500, 'KEYVAULT_PUBLIC_KEY is not configured.');
  if (!label) throw new ApiError(400, 'A key needs a label.');
  if (!apiKey.trim()) throw new ApiError(400, 'A key needs a value. For a local server, type any value.');
  const model = options.model?.trim() || null;
  if (!model && !info.defaultModel) throw new ApiError(400, `Set a model name for ${info.name}, for example ${info.modelHint}.`);
  const typedUrl = info.kind === 'openai' ? options.baseUrl?.trim() || null : null;
  if (typedUrl && !/^https?:\/\//i.test(typedUrl)) throw new ApiError(400, 'The base URL must start with http:// or https://.');
  const baseUrl = typedUrl ?? (info.id === 'openai' ? null : info.baseUrl ?? null);
  if (info.kind === 'openai' && info.id !== 'openai' && !baseUrl) throw new ApiError(400, `Set a base URL for ${info.name}.`);
  const sealed = seal(apiKey.trim(), loadPublicKey(publicKey), ctx.tenantId);
  return tx(ctx, async (t) => {
    const [row] = await t
      .insert(schema.providerKeys)
      .values({ tenantId: ctx.tenantId, provider, label, model, baseUrl, sealed, masked: maskKey(apiKey.trim()), createdBy: ctx.userId })
      .returning({ id: schema.providerKeys.id, masked: schema.providerKeys.masked });
    await audit(t, ctx, 'provider_key.added', row!.id, { provider, label });
    return row!;
  });
}

export async function listProviderKeys(ctx: Ctx) {
  requireRole(ctx, 'read');
  return tx(ctx, (t) =>
    t
      .select({
        id: schema.providerKeys.id,
        provider: schema.providerKeys.provider,
        label: schema.providerKeys.label,
        model: schema.providerKeys.model,
        baseUrl: schema.providerKeys.baseUrl,
        masked: schema.providerKeys.masked,
        createdAt: schema.providerKeys.createdAt,
      })
      .from(schema.providerKeys)
      .orderBy(desc(schema.providerKeys.createdAt)),
  );
}

export async function deleteProviderKey(ctx: Ctx, id: string) {
  requireRole(ctx, 'manage');
  return tx(ctx, async (t) => {
    const deleted = await t
      .delete(schema.providerKeys)
      .where(and(eq(schema.providerKeys.tenantId, ctx.tenantId), eq(schema.providerKeys.id, id)))
      .returning({ id: schema.providerKeys.id });
    if (deleted.length === 0) throw new ApiError(404, 'No key has that id.');
    await audit(t, ctx, 'provider_key.removed', id);
  });
}

const hashKey = (raw: string) => createHash('sha256').update(raw).digest('hex');

const API_KEY_NAME_MAX = 60;
const API_KEY_LIMIT = 20;

async function requireApiKeys(t: TenantTx, ctx: Ctx) {
  if (!(await externalAllowed(t, ctx))) {
    throw new ApiError(403, 'API keys are off in the demo workspace. Sign in to use them in your own workspace.');
  }
}

export async function listApiKeys(ctx: Ctx) {
  requireRole(ctx, 'read');
  return tx(ctx, (t) =>
    t
      .select({ id: schema.apiKeys.id, name: schema.apiKeys.name, prefix: schema.apiKeys.prefix, createdAt: schema.apiKeys.createdAt })
      .from(schema.apiKeys)
      .where(isNull(schema.apiKeys.revokedAt))
      .orderBy(desc(schema.apiKeys.createdAt)),
  );
}

export async function createApiKey(ctx: Ctx, name: string) {
  requireRole(ctx, 'manage');
  const label = name.trim();
  if (!label) throw new ApiError(400, 'An API key needs a name.');
  if (label.length > API_KEY_NAME_MAX) throw new ApiError(400, `The name of an API key has a maximum of ${API_KEY_NAME_MAX} characters.`);
  const raw = `sy_${randomBytes(24).toString('base64url')}`;
  const id = await tx(ctx, async (t) => {
    await requireApiKeys(t, ctx);
    const current = await t.select({ id: schema.apiKeys.id }).from(schema.apiKeys).where(isNull(schema.apiKeys.revokedAt));
    if (current.length >= API_KEY_LIMIT) throw new ApiError(409, `A workspace can have ${API_KEY_LIMIT} API keys. Revoke a key that you do not use.`);
    const [row] = await t
      .insert(schema.apiKeys)
      .values({ tenantId: ctx.tenantId, name: label, prefix: raw.slice(0, 7), hash: hashKey(raw), createdBy: ctx.userId })
      .returning({ id: schema.apiKeys.id });
    await audit(t, ctx, 'api_key.created', label);
    return row!.id;
  });
  return { id, key: raw };
}

export async function revokeApiKey(ctx: Ctx, id: string) {
  requireRole(ctx, 'manage');
  if (!isUuid(id)) throw new ApiError(404, 'No API key has that id.');
  return tx(ctx, async (t) => {
    const revoked = await t
      .update(schema.apiKeys)
      .set({ revokedAt: new Date() })
      .where(and(eq(schema.apiKeys.id, id), isNull(schema.apiKeys.revokedAt)))
      .returning({ name: schema.apiKeys.name });
    if (revoked.length === 0) throw new ApiError(404, 'No API key has that id.');
    await audit(t, ctx, 'api_key.revoked', revoked[0]!.name);
  });
}

export async function ctxForApiKey(db: Db, rawKey: string, via: 'api' | 'webhook' = 'api'): Promise<Ctx> {
  const key = rawKey.trim();
  if (!key) throw new ApiError(401, 'Send a workspace API key as "Authorization: Bearer <key>".');
  const [row] = await db
    .select({ tenantId: schema.apiKeys.tenantId })
    .from(schema.apiKeys)
    .where(and(eq(schema.apiKeys.hash, hashKey(key)), isNull(schema.apiKeys.revokedAt)));
  if (!row) throw new ApiError(401, 'Invalid or revoked API key.');
  return { db, tenantId: row.tenantId, userId: null, role: 'editor', via };
}

export async function triggerWithApiKey(db: Db, rawKey: string, workflowId: string, body: unknown) {
  return startRun(await ctxForApiKey(db, rawKey, 'webhook'), workflowId, body);
}

export async function listAudit(ctx: Ctx, limit = 50) {
  requireRole(ctx, 'manage');
  return tx(ctx, (t) =>
    t
      .select({
        id: schema.auditLog.id,
        actor: schema.auditLog.actor,
        actorName: schema.users.name,
        action: schema.auditLog.action,
        target: schema.auditLog.target,
        data: schema.auditLog.data,
        at: schema.auditLog.at,
      })
      .from(schema.auditLog)
      .leftJoin(schema.users, eq(schema.users.id, schema.auditLog.actor))
      .orderBy(desc(schema.auditLog.at))
      .limit(limit),
  );
}
