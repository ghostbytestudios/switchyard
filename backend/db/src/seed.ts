import { eq } from 'drizzle-orm';
import { incidentSummary, supportTriage, type WorkflowTemplate } from '@switchyard/engine';
import { createDb } from './client';
import { memberships, tenants, users, variables, workflows, workflowVersions } from './schema';

/**
 * Demo data: two workspaces (so tenant isolation can be shown), a demo user
 * who belongs to both, and an approver. Safe to run more than once.
 * Runs as the owner connection, which row-level security does not restrict.
 */
const { db, pool } = createDb();

async function upsertUser(email: string, name: string) {
  const [existing] = await db.select().from(users).where(eq(users.email, email));
  if (existing) return existing;
  const [created] = await db.insert(users).values({ email, name }).returning();
  return created!;
}

async function seedTenant(slug: string, name: string, templates: WorkflowTemplate[], members: [string, 'owner' | 'approver'][]) {
  const [existing] = await db.select().from(tenants).where(eq(tenants.slug, slug));
  if (existing) {
    console.log(`workspace ${slug} already seeded`);
    return existing;
  }
  const [tenant] = await db.insert(tenants).values({ slug, name }).returning();
  for (const [userId, role] of members) {
    await db.insert(memberships).values({ tenantId: tenant!.id, userId, role });
  }
  await db.insert(variables).values({ tenantId: tenant!.id, key: 'company_name', value: name });
  for (const t of templates) {
    const [wf] = await db
      .insert(workflows)
      .values({ tenantId: tenant!.id, name: t.name, description: t.description, sampleInput: t.sampleInput })
      .returning();
    await db.insert(workflowVersions).values({ tenantId: tenant!.id, workflowId: wf!.id, version: 1, graph: t.graph });
  }
  console.log(`seeded workspace ${slug}`);
  return tenant!;
}

try {
  const demo = await upsertUser('demo@switchyard.dev', 'Demo User');
  const approver = await upsertUser('approver@switchyard.dev', 'Avery Approver');
  await seedTenant('acme', 'Acme Support', [supportTriage, incidentSummary], [
    [demo.id, 'owner'],
    [approver.id, 'approver'],
  ]);
  await seedTenant('globex', 'Globex Ops', [incidentSummary], [[demo.id, 'owner']]);
} finally {
  await pool.end();
}
