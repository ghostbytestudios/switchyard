import { and, asc, eq, like } from 'drizzle-orm';
import { schema, type TenantTx } from '@switchyard/db';
import { builtinTools } from '@switchyard/engine';
import { HTTP_TOOL } from '@switchyard/shared';
import { requireExternal } from './connections';
import { ApiError, audit, requireRole, tx, type Ctx } from './context';
import { workspaceDemo } from './demo';

export const toolMethods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

export type CustomToolInput = {
  name: string;
  description: string;
  parameters?: unknown;
  method: string;
  url: string;
  headers?: unknown;
  body?: string;
  connectionId?: string | null;
};

const TOOL_NAME = /^[a-z][a-z0-9_]{0,39}(\.[a-z][a-z0-9_]{0,39})?$/;
const HEADER = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,80}$/;
const reserved = new Set([HTTP_TOOL, ...builtinTools.map((t) => t.name)]);
const reservedPrefixes = new Set([HTTP_TOOL, ...builtinTools.map((t) => t.name)].map((name) => name.split('.')[0]!));
const SERVER_NAME = /^[a-z][a-z0-9_]{0,39}$/;

async function connectionExists(t: TenantTx, ctx: Ctx, connectionId: string) {
  const [connection] = await t
    .select({ id: schema.connections.id })
    .from(schema.connections)
    .where(and(eq(schema.connections.tenantId, ctx.tenantId), eq(schema.connections.id, connectionId)));
  return Boolean(connection);
}

function parseParameters(input: unknown): Record<string, unknown> {
  if (input === undefined || input === null || input === '') return { type: 'object', properties: {} };
  if (typeof input !== 'object' || Array.isArray(input)) throw new ApiError(400, 'The parameters must be a JSON Schema object.');
  const schemaObject = input as Record<string, unknown>;
  if (schemaObject.type !== 'object') throw new ApiError(400, 'The parameters schema must have "type": "object".');
  if (JSON.stringify(schemaObject).length > 20_000) throw new ApiError(400, 'The parameters schema is too large.');
  return schemaObject;
}

function parseHeaders(input: unknown): Record<string, string> {
  if (input === undefined || input === null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) throw new ApiError(400, 'The headers must be a JSON object of names and values.');
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(input)) {
    if (!HEADER.test(name)) throw new ApiError(400, `"${name}" is not a valid header name.`);
    if (typeof value !== 'string') throw new ApiError(400, `The header ${name} must have a text value.`);
    out[name] = value;
  }
  return out;
}

export async function saveCustomTool(ctx: Ctx, input: CustomToolInput) {
  requireRole(ctx, 'manage');
  const name = input.name.trim();
  if (!TOOL_NAME.test(name)) throw new ApiError(400, 'Use lowercase letters, digits and _ for the tool name. One dot is permitted, for example tickets.create.');
  if (reserved.has(name)) throw new ApiError(400, `The name "${name}" is a built-in tool.`);
  const description = input.description.trim();
  if (!description || description.length > 500) throw new ApiError(400, 'A tool needs a description of 500 characters or less. The model reads it to decide when to call the tool.');
  if (!toolMethods.includes(input.method as (typeof toolMethods)[number])) throw new ApiError(400, `The method "${input.method}" is not available.`);
  const url = input.url.trim();
  if (!/^https?:\/\//i.test(url) && !url.startsWith('{{')) throw new ApiError(400, 'The URL must start with http:// or https://.');
  if (url.length > 2000) throw new ApiError(400, 'The URL is too long.');
  const body = input.body ?? '';
  if (body.length > 100_000) throw new ApiError(400, 'The body is too long.');
  const parameters = parseParameters(input.parameters);
  const headers = parseHeaders(input.headers);
  const connectionId = input.connectionId || null;
  return tx(ctx, async (t) => {
    await requireExternal(t, ctx);
    if (connectionId && !(await connectionExists(t, ctx, connectionId))) throw new ApiError(400, 'The connection does not exist.');
    const prefix = name.split('.')[0]!;
    const [server] = await t.select({ id: schema.mcpServers.id }).from(schema.mcpServers).where(eq(schema.mcpServers.name, prefix));
    if (server && name.includes('.')) throw new ApiError(400, `The name "${prefix}" is an MCP server of this workspace. Use a different first part for the tool name.`);
    const values = { description, parameters, method: input.method, url, headers, body, connectionId };
    const [row] = await t
      .insert(schema.customTools)
      .values({ tenantId: ctx.tenantId, name, ...values, createdBy: ctx.userId })
      .onConflictDoUpdate({ target: [schema.customTools.tenantId, schema.customTools.name], set: { ...values, updatedAt: new Date() } })
      .returning({ id: schema.customTools.id, name: schema.customTools.name });
    await audit(t, ctx, 'custom_tool.saved', row!.id, { name, method: input.method });
    return row!;
  });
}

export async function listCustomTools(ctx: Ctx) {
  requireRole(ctx, 'read');
  return tx(ctx, (t) =>
    t
      .select({
        id: schema.customTools.id,
        name: schema.customTools.name,
        description: schema.customTools.description,
        parameters: schema.customTools.parameters,
        method: schema.customTools.method,
        url: schema.customTools.url,
        headers: schema.customTools.headers,
        body: schema.customTools.body,
        connectionId: schema.customTools.connectionId,
        updatedAt: schema.customTools.updatedAt,
      })
      .from(schema.customTools)
      .orderBy(asc(schema.customTools.name)),
  );
}

export async function deleteCustomTool(ctx: Ctx, id: string) {
  requireRole(ctx, 'manage');
  return tx(ctx, async (t) => {
    const deleted = await t
      .delete(schema.customTools)
      .where(and(eq(schema.customTools.tenantId, ctx.tenantId), eq(schema.customTools.id, id)))
      .returning({ name: schema.customTools.name });
    if (deleted.length === 0) throw new ApiError(404, 'No tool has that id.');
    await audit(t, ctx, 'custom_tool.removed', id, { name: deleted[0]!.name });
  });
}

export type McpServerInput = { name: string; url: string; connectionId?: string | null };

export async function saveMcpServer(ctx: Ctx, input: McpServerInput) {
  requireRole(ctx, 'manage');
  const name = input.name.trim();
  if (!SERVER_NAME.test(name)) throw new ApiError(400, 'Use lowercase letters, digits and _ for the server name.');
  if (reservedPrefixes.has(name)) throw new ApiError(400, `The name "${name}" is in use by the built-in tools.`);
  const url = input.url.trim();
  if (!/^https?:\/\/[^\s]+$/i.test(url) || url.length > 2000) throw new ApiError(400, 'The URL must start with http:// or https://.');
  const connectionId = input.connectionId || null;
  return tx(ctx, async (t) => {
    await requireExternal(t, ctx);
    if (connectionId && !(await connectionExists(t, ctx, connectionId))) throw new ApiError(400, 'The connection does not exist.');
    const [clash] = await t.select({ id: schema.customTools.id }).from(schema.customTools).where(like(schema.customTools.name, `${name}.%`));
    if (clash) throw new ApiError(400, `A custom tool has a name that starts with "${name}.". Use a different server name.`);
    const values = { url, connectionId, status: 'pending' as const, lastError: null, updatedAt: new Date() };
    const [row] = await t
      .insert(schema.mcpServers)
      .values({ tenantId: ctx.tenantId, name, ...values, createdBy: ctx.userId })
      .onConflictDoUpdate({ target: [schema.mcpServers.tenantId, schema.mcpServers.name], set: values })
      .returning({ id: schema.mcpServers.id, name: schema.mcpServers.name });
    await audit(t, ctx, 'mcp_server.saved', row!.id, { name, url });
    return row!;
  });
}

export async function listMcpServers(ctx: Ctx) {
  requireRole(ctx, 'read');
  return tx(ctx, (t) =>
    t
      .select({
        id: schema.mcpServers.id,
        name: schema.mcpServers.name,
        url: schema.mcpServers.url,
        connectionId: schema.mcpServers.connectionId,
        status: schema.mcpServers.status,
        protocol: schema.mcpServers.protocol,
        tools: schema.mcpServers.tools,
        lastError: schema.mcpServers.lastError,
        syncedAt: schema.mcpServers.syncedAt,
      })
      .from(schema.mcpServers)
      .orderBy(asc(schema.mcpServers.name)),
  );
}

export async function refreshMcpServer(ctx: Ctx, id: string) {
  requireRole(ctx, 'manage');
  return tx(ctx, async (t) => {
    await requireExternal(t, ctx);
    const updated = await t
      .update(schema.mcpServers)
      .set({ status: 'pending', lastError: null, updatedAt: new Date() })
      .where(and(eq(schema.mcpServers.tenantId, ctx.tenantId), eq(schema.mcpServers.id, id)))
      .returning({ id: schema.mcpServers.id });
    if (updated.length === 0) throw new ApiError(404, 'No MCP server has that id.');
  });
}

export async function deleteMcpServer(ctx: Ctx, id: string) {
  requireRole(ctx, 'manage');
  return tx(ctx, async (t) => {
    const deleted = await t
      .delete(schema.mcpServers)
      .where(and(eq(schema.mcpServers.tenantId, ctx.tenantId), eq(schema.mcpServers.id, id)))
      .returning({ name: schema.mcpServers.name });
    if (deleted.length === 0) throw new ApiError(404, 'No MCP server has that id.');
    await audit(t, ctx, 'mcp_server.removed', id, { name: deleted[0]!.name });
  });
}

export async function listWorkspaceTools(ctx: Ctx) {
  const [custom, servers, demo] = await Promise.all([listCustomTools(ctx), listMcpServers(ctx), workspaceDemo(ctx)]);
  return [
    ...(demo ? builtinTools : []).map(({ name, description }) => ({ name, description, source: 'built-in' as const })),
    ...custom.map(({ name, description }) => ({ name, description, source: 'custom' as const })),
    ...servers.flatMap((server) =>
      server.tools.map((tool) => ({ name: `${server.name}.${tool.name}`, description: tool.description, source: 'mcp' as const })),
    ),
  ];
}
