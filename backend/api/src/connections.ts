import { and, desc, eq } from 'drizzle-orm';
import { schema, type TenantTx } from '@switchyard/db';
import { loadPublicKey, seal } from '@switchyard/keyvault';
import { ApiError, audit, requireRole, tx, type Ctx } from './context';

export const connectionKinds = ['bearer', 'header', 'basic', 'query'] as const;
export type ConnectionKind = (typeof connectionKinds)[number];

export type ConnectionInput = {
  name: string;
  kind: string;
  host: string;
  param?: string;
  secret: string;
};

const NAME = /^[a-z][a-z0-9_]{0,39}$/;
const HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$/;
const HEADER = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,80}$/;
const BLOCKED_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection']);

export const demoExternal = () => process.env.SWITCHYARD_DEMO_EXTERNAL === '1';

export const codeNodesEnabled = () => Boolean(process.env.CODE_RUNNER_URL?.trim());

export async function externalAllowed(t: TenantTx, ctx: Ctx): Promise<boolean> {
  if (demoExternal()) return true;
  const [row] = await t
    .select({ externalAccess: schema.tenants.externalAccess })
    .from(schema.tenants)
    .where(eq(schema.tenants.id, ctx.tenantId));
  return row?.externalAccess ?? false;
}

export async function requireExternal(t: TenantTx, ctx: Ctx) {
  if (!(await externalAllowed(t, ctx))) {
    throw new ApiError(403, 'Connections, HTTP requests, code nodes, custom tools and MCP servers are off in the demo workspace. Sign in to use them in your own workspace.');
  }
}

export const maskSecret = (secret: string) => (secret.length >= 16 ? `…${secret.slice(-4)}` : '…');

export function normalizeHost(typed: string): string {
  const text = typed.trim().toLowerCase();
  if (!text) throw new ApiError(400, 'A connection needs a host, for example api.example.com.');
  let host = text;
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(text)) {
    try {
      host = new URL(text).host;
    } catch {
      throw new ApiError(400, 'The host is not a valid address.');
    }
  } else {
    host = text.split('/')[0]!;
  }
  if (!HOST.test(host)) throw new ApiError(400, 'Type the host only, for example api.example.com or api.example.com:8443.');
  return host;
}

export async function saveConnection(ctx: Ctx, input: ConnectionInput) {
  requireRole(ctx, 'manage');
  const name = input.name.trim();
  if (!NAME.test(name)) throw new ApiError(400, 'Use lowercase letters, digits and _ for the connection name.');
  if (!connectionKinds.includes(input.kind as ConnectionKind)) throw new ApiError(400, `No connection type has the id "${input.kind}".`);
  const kind = input.kind as ConnectionKind;
  const host = normalizeHost(input.host);
  const secret = input.secret.trim();
  if (!secret) throw new ApiError(400, 'A connection needs a secret value.');
  let param: string | null = input.param?.trim() || null;
  if (kind === 'bearer') param = null;
  if (kind === 'header') {
    if (!param || !HEADER.test(param)) throw new ApiError(400, 'Set a header name, for example X-API-Key.');
    if (BLOCKED_HEADERS.has(param.toLowerCase())) throw new ApiError(400, `A connection cannot set the ${param} header.`);
  }
  if (kind === 'query' && (!param || !/^[A-Za-z0-9_.-]{1,80}$/.test(param))) throw new ApiError(400, 'Set a query parameter name, for example api_key.');
  if (kind === 'basic' && (!param || param.includes(':') || param.length > 200)) throw new ApiError(400, 'Set a user name without a colon.');
  const publicKey = process.env.KEYVAULT_PUBLIC_KEY;
  if (!publicKey) throw new ApiError(500, 'KEYVAULT_PUBLIC_KEY is not configured.');
  const sealed = seal(secret, loadPublicKey(publicKey), ctx.tenantId);
  return tx(ctx, async (t) => {
    await requireExternal(t, ctx);
    const [taken] = await t
      .select({ id: schema.connections.id })
      .from(schema.connections)
      .where(and(eq(schema.connections.tenantId, ctx.tenantId), eq(schema.connections.name, name)));
    if (taken) throw new ApiError(409, `A connection with the name "${name}" exists already.`);
    const [row] = await t
      .insert(schema.connections)
      .values({ tenantId: ctx.tenantId, name, kind, host, param, sealed, masked: maskSecret(secret), createdBy: ctx.userId })
      .returning({ id: schema.connections.id, masked: schema.connections.masked });
    await audit(t, ctx, 'connection.added', row!.id, { name, kind, host });
    return row!;
  });
}

export async function listConnections(ctx: Ctx) {
  requireRole(ctx, 'read');
  return tx(ctx, (t) =>
    t
      .select({
        id: schema.connections.id,
        name: schema.connections.name,
        kind: schema.connections.kind,
        host: schema.connections.host,
        param: schema.connections.param,
        masked: schema.connections.masked,
        createdAt: schema.connections.createdAt,
      })
      .from(schema.connections)
      .orderBy(desc(schema.connections.createdAt)),
  );
}

export async function deleteConnection(ctx: Ctx, id: string) {
  requireRole(ctx, 'manage');
  return tx(ctx, async (t) => {
    const deleted = await t
      .delete(schema.connections)
      .where(and(eq(schema.connections.tenantId, ctx.tenantId), eq(schema.connections.id, id)))
      .returning({ id: schema.connections.id, name: schema.connections.name });
    if (deleted.length === 0) throw new ApiError(404, 'No connection has that id.');
    await audit(t, ctx, 'connection.removed', id, { name: deleted[0]!.name });
  });
}

export async function workspaceExternal(ctx: Ctx) {
  requireRole(ctx, 'read');
  return tx(ctx, (t) => externalAllowed(t, ctx));
}
