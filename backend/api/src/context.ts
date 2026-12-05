import { and, eq } from 'drizzle-orm';
import { schema, withTenant, type Db, type Role, type TenantTx } from '@switchyard/db';

export type Ctx = {
  db: Db;
  tenantId: string;
  userId: string | null;
  role: Role;
  via?: 'schedule' | 'webhook' | 'api';
};

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: string) => UUID.test(value);

export type Action = 'read' | 'edit' | 'run' | 'approve' | 'manage';

const allowed: Record<Role, Action[]> = {
  owner: ['read', 'edit', 'run', 'approve', 'manage'],
  editor: ['read', 'edit', 'run', 'approve'],
  approver: ['read', 'approve'],
  viewer: ['read'],
};

export function requireRole(ctx: Ctx, action: Action) {
  if (!allowed[ctx.role].includes(action)) {
    throw new ApiError(403, `Your role (${ctx.role}) can't ${action} in this workspace.`);
  }
}

export function tx<T>(ctx: Ctx, fn: (tx: TenantTx) => Promise<T>) {
  return withTenant(ctx.db, ctx.tenantId, fn);
}

export async function audit(t: TenantTx, ctx: Ctx, action: string, target?: string, data: Record<string, unknown> = {}) {
  const record = ctx.via ? { ...data, via: ctx.via } : data;
  await t.insert(schema.auditLog).values({ tenantId: ctx.tenantId, actor: ctx.userId, action, target, data: record });
}

export type Session = {
  user: { id: string; email: string; name: string };
  workspaces: { id: string; slug: string; name: string; role: Role }[];
  active: { id: string; slug: string; name: string; role: Role };
};

export async function sessionFor(db: Db, email: string, workspaceSlug?: string): Promise<Session> {
  const [user] = await db.select().from(schema.users).where(eq(schema.users.email, email));
  if (!user) throw new ApiError(401, 'No account for this email. Run npm run db:seed for the demo user.');
  const rows = await db
    .select({ id: schema.tenants.id, slug: schema.tenants.slug, name: schema.tenants.name, role: schema.memberships.role })
    .from(schema.memberships)
    .innerJoin(schema.tenants, eq(schema.tenants.id, schema.memberships.tenantId))
    .where(eq(schema.memberships.userId, user.id))
    .orderBy(schema.tenants.name);
  const active = rows.find((r) => r.slug === workspaceSlug) ?? rows[0];
  if (!active) throw new ApiError(403, 'This account is not in any workspace.');
  return { user: { id: user.id, email: user.email, name: user.name }, workspaces: rows, active };
}

export function ctxFor(db: Db, session: Session): Ctx {
  return { db, tenantId: session.active.id, userId: session.user.id, role: session.active.role };
}

export async function membershipRole(db: Db, tenantId: string, userId: string) {
  const [row] = await db
    .select({ role: schema.memberships.role })
    .from(schema.memberships)
    .where(and(eq(schema.memberships.tenantId, tenantId), eq(schema.memberships.userId, userId)));
  return row?.role;
}
