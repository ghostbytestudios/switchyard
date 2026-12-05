import { eq } from 'drizzle-orm';
import { schema, type TenantTx } from '@switchyard/db';
import { requireRole, tx, type Ctx } from './context';

export async function isDemoWorkspace(t: TenantTx, ctx: Ctx): Promise<boolean> {
  const [row] = await t.select({ demo: schema.tenants.demo }).from(schema.tenants).where(eq(schema.tenants.id, ctx.tenantId));
  return row?.demo ?? false;
}

export async function workspaceDemo(ctx: Ctx) {
  requireRole(ctx, 'read');
  return tx(ctx, (t) => isDemoWorkspace(t, ctx));
}
