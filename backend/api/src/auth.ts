import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { schema, type Db } from '@switchyard/db';

export type AuthUser = { id: string; email: string; name: string };

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isEmailAllowed(email: string): boolean {
  const raw = process.env.AUTH_ALLOWED_EMAILS?.trim();
  if (!raw) return true;
  const allow = raw
    .split(',')
    .map((e) => normalizeEmail(e))
    .filter(Boolean);
  return allow.includes(normalizeEmail(email));
}

function slugFor(email: string): string {
  const base = normalizeEmail(email)
    .split('@')[0]!
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return base || 'workspace';
}

async function freeSlug(db: Db, wanted: string): Promise<string> {
  let slug = wanted;
  for (let i = 0; i < 5; i += 1) {
    const [taken] = await db.select({ id: schema.tenants.id }).from(schema.tenants).where(eq(schema.tenants.slug, slug));
    if (!taken) return slug;
    slug = `${wanted}-${randomBytes(2).toString('hex')}`;
  }
  return `${wanted}-${randomBytes(4).toString('hex')}`;
}

async function createPersonalWorkspace(db: Db, user: AuthUser): Promise<void> {
  const slug = await freeSlug(db, slugFor(user.email));
  const name = `${user.name}'s workspace`;
  const [tenant] = await db.insert(schema.tenants).values({ slug, name }).returning({ id: schema.tenants.id });
  await db.insert(schema.memberships).values({ tenantId: tenant!.id, userId: user.id, role: 'owner' });
  await db.insert(schema.variables).values({ tenantId: tenant!.id, key: 'company_name', value: name });
}

export async function provisionUser(db: Db, input: { email: string; name: string }): Promise<AuthUser> {
  const email = normalizeEmail(input.email);
  const name = input.name.trim() || email;
  const [existing] = await db.select().from(schema.users).where(eq(schema.users.email, email));
  const user: AuthUser = existing ?? (await db.insert(schema.users).values({ email, name }).returning())[0]!;
  const member = await db
    .select({ tenantId: schema.memberships.tenantId })
    .from(schema.memberships)
    .where(eq(schema.memberships.userId, user.id))
    .limit(1);
  if (member.length === 0) await createPersonalWorkspace(db, user);
  return user;
}
