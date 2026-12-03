import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { schema, type Db } from '@switchyard/db';
import { loadPublicKey, maskKey, seal } from '@switchyard/keyvault';
import { ApiError, audit, requireRole, tx, type Ctx } from './context';
import { startRun } from './runs';

// ---- Variables ({{ $vars.key }} in node settings) -------------------------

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

// ---- Model keys (bring your own key) -------------------------------------

export async function saveProviderKey(ctx: Ctx, provider: 'anthropic' | 'openai', label: string, apiKey: string) {
  requireRole(ctx, 'manage');
  const publicKey = process.env.KEYVAULT_PUBLIC_KEY;
  if (!publicKey) throw new ApiError(500, 'KEYVAULT_PUBLIC_KEY is not configured.');
  // Sealed here with the public key; only the worker's private key can open it.
  const sealed = seal(apiKey.trim(), loadPublicKey(publicKey), ctx.tenantId);
  return tx(ctx, async (t) => {
    const [row] = await t
      .insert(schema.providerKeys)
      .values({ tenantId: ctx.tenantId, provider, label, sealed, masked: maskKey(apiKey.trim()), createdBy: ctx.userId })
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
        masked: schema.providerKeys.masked,
        createdAt: schema.providerKeys.createdAt,
      })
      .from(schema.providerKeys)
      .orderBy(desc(schema.providerKeys.createdAt)),
  );
}

// ---- Workspace API keys (webhook triggers) -------------------------------

const hashKey = (raw: string) => createHash('sha256').update(raw).digest('hex');

/** Returns the raw key once. Only its hash is stored. */
export async function createApiKey(ctx: Ctx, name: string) {
  requireRole(ctx, 'manage');
  const raw = `sy_${randomBytes(24).toString('base64url')}`;
  await tx(ctx, async (t) => {
    await t.insert(schema.apiKeys).values({ tenantId: ctx.tenantId, name, prefix: raw.slice(0, 7), hash: hashKey(raw), createdBy: ctx.userId });
    await audit(t, ctx, 'api_key.created', name);
  });
  return { key: raw };
}

/**
 * POST /api/hooks/:workflowId with "Authorization: Bearer sy_...". The key
 * decides the tenant; the run then goes through the normal, RLS-scoped path.
 */
export async function triggerWithApiKey(db: Db, rawKey: string, workflowId: string, body: unknown) {
  const [key] = await db
    .select({ tenantId: schema.apiKeys.tenantId })
    .from(schema.apiKeys)
    .where(and(eq(schema.apiKeys.hash, hashKey(rawKey)), isNull(schema.apiKeys.revokedAt)));
  if (!key) throw new ApiError(401, 'Invalid or revoked API key.');
  return startRun({ db, tenantId: key.tenantId, userId: null, role: 'editor' }, workflowId, body);
}

export async function listAudit(ctx: Ctx, limit = 50) {
  requireRole(ctx, 'manage');
  return tx(ctx, (t) => t.select().from(schema.auditLog).orderBy(desc(schema.auditLog.at)).limit(limit));
}
