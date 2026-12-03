import { and, eq } from 'drizzle-orm';
import { schema, withTenant, type Db, type Role, type TenantTx } from '@switchyard/db';

export type Ctx = {
  db: Db;
  tenantId: string;
  /** Null when a request comes in through a workspace API key. */
  userId: string | null;
  role: Role;
};

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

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

/** Every tenant query goes through here, so row-level security always applies. */
export function tx<T>(ctx: Ctx, fn: (tx: TenantTx) => Promise<T>) {
  return withTenant(ctx.db, ctx.tenantId, fn);
}

export async function audit(t: TenantTx, ctx: Ctx, action: string, target?: string, data: Record<string, unknown> = {}) {
  await t.insert(schema.auditLog).values({ tenantId: ctx.tenantId, actor: ctx.userId, action, target, data });
}

export type Session = {
  user: { id: string; email: string; name: string };
  workspaces: { id: string; slug: string; name: string; role: Role }[];
  active: { id: string; slug: string; name: string; role: Role };
};

/**
 * Looks up a user's workspaces. This is the one place the app reads across
 * tenants, so it runs on the owner connection and returns only the user's own
 * memberships.
 *
 * Demo auth: the frontend passes a fixed demo email. Swap in a real auth
 * library (Better Auth or Auth.js) and pass the signed-in user's email.
 */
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
