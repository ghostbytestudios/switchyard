import { desc, eq } from 'drizzle-orm';
import { nextOccurrences, schema, syncSchedule, type TenantTx } from '@switchyard/db';
import { GraphError, scheduleOf, templates, validateGraph } from '@switchyard/engine';
import { workflowGraph, type WorkflowGraph } from '@switchyard/shared';
import { requireExternal } from './connections';
import { ApiError, audit, requireRole, tx, type Ctx } from './context';
import { isDemoWorkspace } from './demo';

export function listTemplates() {
  return templates.map(({ slug, name, description }) => ({ slug, name, description }));
}

export async function listWorkflows(ctx: Ctx) {
  requireRole(ctx, 'read');
  return tx(ctx, (t) =>
    t
      .select({
        id: schema.workflows.id,
        name: schema.workflows.name,
        description: schema.workflows.description,
        currentVersion: schema.workflows.currentVersion,
        updatedAt: schema.workflows.updatedAt,
      })
      .from(schema.workflows)
      .orderBy(desc(schema.workflows.updatedAt)),
  );
}

export async function getWorkflow(ctx: Ctx, id: string) {
  requireRole(ctx, 'read');
  return tx(ctx, async (t) => {
    const [wf] = await t.select().from(schema.workflows).where(eq(schema.workflows.id, id));
    if (!wf) throw new ApiError(404, 'Workflow not found.');
    const [version] = await t
      .select()
      .from(schema.workflowVersions)
      .where(eq(schema.workflowVersions.workflowId, id))
      .orderBy(desc(schema.workflowVersions.version))
      .limit(1);
    const recentRuns = await t
      .select({ id: schema.runs.id, status: schema.runs.status, createdAt: schema.runs.createdAt })
      .from(schema.runs)
      .where(eq(schema.runs.workflowId, id))
      .orderBy(desc(schema.runs.createdAt))
      .limit(10);
    return { workflow: wf, version: version!, recentRuns };
  });
}

export async function createFromTemplate(ctx: Ctx, slug: string) {
  requireRole(ctx, 'edit');
  const template = templates.find((t) => t.slug === slug);
  if (!template) throw new ApiError(404, 'Template not found.');
  return tx(ctx, async (t) => {
    if (!(await isDemoWorkspace(t, ctx))) throw new ApiError(403, 'Templates are available only in the demo workspace.');
    const [wf] = await t
      .insert(schema.workflows)
      .values({ tenantId: ctx.tenantId, name: template.name, description: template.description, sampleInput: template.sampleInput })
      .returning();
    await t
      .insert(schema.workflowVersions)
      .values({ tenantId: ctx.tenantId, workflowId: wf!.id, version: 1, graph: template.graph, createdBy: ctx.userId });
    await applySchedule(t, ctx, wf!.id, template.graph);
    await audit(t, ctx, 'workflow.created', wf!.id, { template: slug });
    return wf!;
  });
}

export function parseGraph(input: unknown): WorkflowGraph {
  const parsed = workflowGraph.safeParse(input);
  if (!parsed.success) throw new ApiError(400, `Invalid workflow: ${parsed.error.issues[0]?.message ?? 'unknown error'}`);
  try {
    validateGraph(parsed.data);
  } catch (err) {
    if (err instanceof GraphError) throw new ApiError(400, err.message);
    throw err;
  }
  return parsed.data;
}

async function checkSchedule(graph: WorkflowGraph) {
  const spec = scheduleOf(graph);
  if (!spec) return;
  try {
    await nextOccurrences(spec, 1);
  } catch (err) {
    throw new ApiError(400, `Invalid schedule "${spec.cron}" in ${spec.timezone}: ${(err as Error).message}`);
  }
}

async function applySchedule(t: TenantTx, ctx: Ctx, workflowId: string, graph: WorkflowGraph) {
  const spec = scheduleOf(graph);
  await syncSchedule(t, { tenantId: ctx.tenantId, workflowId }, spec && { cron: spec.cron, timezone: spec.timezone });
}

async function checkExternal(t: TenantTx, ctx: Ctx, graph: WorkflowGraph) {
  const requests = graph.nodes.filter((n) => n.type === 'http');
  if (requests.length === 0) return;
  await requireExternal(t, ctx);
  const known = new Set((await t.select({ id: schema.connections.id }).from(schema.connections)).map((c) => c.id));
  for (const node of requests) {
    if (node.config.connectionId && !known.has(node.config.connectionId)) {
      throw new ApiError(400, `The node "${node.name}" uses a connection that does not exist.`);
    }
  }
}

async function checkSubworkflows(t: TenantTx, workflowId: string, graph: WorkflowGraph) {
  const calls = graph.nodes.filter((n) => n.type === 'subworkflow');
  if (calls.length === 0) return;
  const known = new Set((await t.select({ id: schema.workflows.id }).from(schema.workflows)).map((w) => w.id));
  for (const node of calls) {
    if (node.config.workflowId === workflowId) throw new ApiError(400, `The node "${node.name}" cannot run its own workflow.`);
    if (!known.has(node.config.workflowId)) throw new ApiError(400, `The node "${node.name}" uses a workflow that does not exist.`);
  }
}

export async function saveVersion(ctx: Ctx, workflowId: string, graphInput: unknown) {
  requireRole(ctx, 'edit');
  const graph = parseGraph(graphInput);
  await checkSchedule(graph);
  return tx(ctx, async (t) => {
    const [wf] = await t.select().from(schema.workflows).where(eq(schema.workflows.id, workflowId)).for('update');
    if (!wf) throw new ApiError(404, 'Workflow not found.');
    await checkExternal(t, ctx, graph);
    await checkSubworkflows(t, workflowId, graph);
    const version = wf.currentVersion + 1;
    const [row] = await t
      .insert(schema.workflowVersions)
      .values({ tenantId: ctx.tenantId, workflowId, version, graph, createdBy: ctx.userId })
      .returning();
    await t
      .update(schema.workflows)
      .set({ currentVersion: version, updatedAt: new Date() })
      .where(eq(schema.workflows.id, workflowId));
    await applySchedule(t, ctx, workflowId, graph);
    await audit(t, ctx, 'workflow.version_saved', workflowId, { version });
    return row!;
  });
}

export async function exportWorkflow(ctx: Ctx, workflowId: string) {
  const { workflow, version } = await getWorkflow(ctx, workflowId);
  return { format: 'switchyard.workflow/v1', name: workflow.name, description: workflow.description, graph: version.graph };
}

