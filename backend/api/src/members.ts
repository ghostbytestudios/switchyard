import { and, eq } from 'drizzle-orm';
import { schema, type Role, type TenantTx } from '@switchyard/db';
import { normalizeEmail } from './auth';
import { ApiError, audit, requireRole, tx, type Ctx } from './context';
import { isDemoWorkspace } from './demo';

export const roles: Role[] = ['owner', 'editor', 'approver', 'viewer'];

function parseRole(role: string): Role {
  if (!roles.includes(role as Role)) throw new ApiError(400, `Unknown role "${role}".`);
  return role as Role;
}

export async function listMembers(ctx: Ctx) {
  requireRole(ctx, 'read');
  return tx(ctx, (t) =>
    t
      .select({
        userId: schema.users.id,
        email: schema.users.email,
        name: schema.users.name,
        role: schema.memberships.role,
        createdAt: schema.memberships.createdAt,
      })
      .from(schema.memberships)
      .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
      .orderBy(schema.users.name),
  );
}

export async function addMember(ctx: Ctx, email: string, role: string) {
  requireRole(ctx, 'manage');
  const next = parseRole(role);
  const clean = normalizeEmail(email);
  const [user] = await ctx.db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, clean));
  if (!user) throw new ApiError(404, 'No account has that email. The person must sign in once first.');
  return tx(ctx, async (t) => {
    if (await isDemoWorkspace(t, ctx)) throw new ApiError(403, 'The demo workspace does not accept new members.');
    const [already] = await t
      .select({ userId: schema.memberships.userId })
      .from(schema.memberships)
      .where(and(eq(schema.memberships.tenantId, ctx.tenantId), eq(schema.memberships.userId, user.id)));
    if (already) throw new ApiError(409, 'That person is already a member.');
    await t.insert(schema.memberships).values({ tenantId: ctx.tenantId, userId: user.id, role: next });
    await audit(t, ctx, 'member.added', user.id, { email: clean, role: next });
    return { userId: user.id };
  });
}

async function ownerCount(t: TenantTx) {
  const owners = await t
    .select({ userId: schema.memberships.userId })
    .from(schema.memberships)
    .where(eq(schema.memberships.role, 'owner'));
  return owners.length;
}

export async function setMemberRole(ctx: Ctx, userId: string, role: string) {
  requireRole(ctx, 'manage');
  const next = parseRole(role);
  return tx(ctx, async (t) => {
    const [member] = await t
      .select({ role: schema.memberships.role })
      .from(schema.memberships)
      .where(and(eq(schema.memberships.tenantId, ctx.tenantId), eq(schema.memberships.userId, userId)));
    if (!member) throw new ApiError(404, 'That person is not a member.');
    if (member.role === next) return;
    if (member.role === 'owner' && next !== 'owner' && (await ownerCount(t)) <= 1) {
      throw new ApiError(409, 'Give another member the owner role first. A workspace keeps at least one owner.');
    }
    await t
      .update(schema.memberships)
      .set({ role: next })
      .where(and(eq(schema.memberships.tenantId, ctx.tenantId), eq(schema.memberships.userId, userId)));
    await audit(t, ctx, 'member.role_changed', userId, { role: next });
  });
}

export async function removeMember(ctx: Ctx, userId: string) {
  requireRole(ctx, 'manage');
  return tx(ctx, async (t) => {
    const [member] = await t
      .select({ role: schema.memberships.role })
      .from(schema.memberships)
      .where(and(eq(schema.memberships.tenantId, ctx.tenantId), eq(schema.memberships.userId, userId)));
    if (!member) throw new ApiError(404, 'That person is not a member.');
    if (member.role === 'owner' && (await ownerCount(t)) <= 1) {
      throw new ApiError(409, 'Give another member the owner role first. A workspace keeps at least one owner.');
    }
    await t
      .delete(schema.memberships)
      .where(and(eq(schema.memberships.tenantId, ctx.tenantId), eq(schema.memberships.userId, userId)));
    await audit(t, ctx, 'member.removed', userId);
  });
}
