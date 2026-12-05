import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { nextOccurrences, schema, syncSchedule, type TenantTx } from '@switchyard/db';
import { GraphError, scheduleOf, templates, validateGraph } from '@switchyard/engine';
import { workflowGraph, type WorkflowGraph } from '@switchyard/shared';
import { codeNodesEnabled, requireExternal } from './connections';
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
    return insertWorkflow(t, ctx, template, { template: slug });
  });
}

const NAME_MAX = 80;
const DESCRIPTION_MAX = 500;
const SAMPLE_MAX = 20_000;
export const WORKFLOW_FORMAT = 'switchyard.workflow/v1';

function cleanName(input: unknown): string {
  const name = typeof input === 'string' ? input.trim() : '';
  if (!name) throw new ApiError(400, 'A workflow needs a name.');
  if (name.length > NAME_MAX) throw new ApiError(400, `A workflow name can have ${NAME_MAX} characters at most.`);
  return name;
}

function cleanDescription(input: unknown): string {
  const description = typeof input === 'string' ? input.trim() : '';
  if (description.length > DESCRIPTION_MAX) {
    throw new ApiError(400, `A workflow description can have ${DESCRIPTION_MAX} characters at most.`);
  }
  return description;
}

function cleanSample(input: unknown): { text: string } {
  const text = (input as { text?: unknown } | null | undefined)?.text;
  return { text: typeof text === 'string' ? text.slice(0, SAMPLE_MAX) : '' };
}

export function blankGraph(): WorkflowGraph {
  return {
    nodes: [{ id: 'trigger_1', name: 'Start', type: 'trigger', position: { x: 0, y: 0 }, config: { kind: 'manual' } }],
    edges: [],
    state: {},
  };
}

type NewWorkflow = { name: string; description: string; sampleInput: { text: string }; graph: WorkflowGraph };

async function insertWorkflow(t: TenantTx, ctx: Ctx, input: NewWorkflow, source: Record<string, unknown>) {
  const [wf] = await t
    .insert(schema.workflows)
    .values({ tenantId: ctx.tenantId, name: input.name, description: input.description, sampleInput: input.sampleInput })
    .returning();
  await t
    .insert(schema.workflowVersions)
    .values({ tenantId: ctx.tenantId, workflowId: wf!.id, version: 1, graph: input.graph, createdBy: ctx.userId });
  await applySchedule(t, ctx, wf!.id, input.graph);
  await audit(t, ctx, 'workflow.created', wf!.id, source);
  return wf!;
}

export async function createBlank(ctx: Ctx, input: { name?: unknown; description?: unknown }) {
  requireRole(ctx, 'edit');
  const name = cleanName(input.name);
  const description = cleanDescription(input.description);
  return tx(ctx, (t) => insertWorkflow(t, ctx, { name, description, sampleInput: { text: '' }, graph: blankGraph() }, { blank: true }));
}

export async function importWorkflow(ctx: Ctx, input: unknown) {
  requireRole(ctx, 'edit');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ApiError(400, 'The file is not a workflow export.');
  const file = input as { format?: unknown; name?: unknown; description?: unknown; sampleInput?: unknown; graph?: unknown };
  if (file.format !== WORKFLOW_FORMAT) {
    throw new ApiError(400, `The file is not a Switchyard workflow export. The format must be "${WORKFLOW_FORMAT}".`);
  }
  const name = cleanName(file.name);
  const description = cleanDescription(file.description);
  const graph = parseGraph(file.graph);
  await checkSchedule(graph);
  return tx(ctx, async (t) => {
    await checkExternal(t, ctx, graph);
    await checkSubworkflows(t, null, graph);
    return insertWorkflow(t, ctx, { name, description, sampleInput: cleanSample(file.sampleInput), graph }, { imported: true });
  });
}

function copyName(name: string, taken: Set<string>): string {
  const base = name.replace(/ \(copy(?: \d+)?\)$/, '');
  for (let i = 1; ; i++) {
    const suffix = i === 1 ? ' (copy)' : ` (copy ${i})`;
    const candidate = `${base.slice(0, NAME_MAX - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export async function duplicateWorkflow(ctx: Ctx, workflowId: string) {
  requireRole(ctx, 'edit');
  return tx(ctx, async (t) => {
    const [wf] = await t.select().from(schema.workflows).where(eq(schema.workflows.id, workflowId));
    if (!wf) throw new ApiError(404, 'Workflow not found.');
    const [version] = await t
      .select()
      .from(schema.workflowVersions)
      .where(and(eq(schema.workflowVersions.workflowId, workflowId), eq(schema.workflowVersions.version, wf.currentVersion)));
    if (!version) throw new ApiError(404, 'Workflow not found.');
    const taken = new Set((await t.select({ name: schema.workflows.name }).from(schema.workflows)).map((w) => w.name));
    return insertWorkflow(
      t,
      ctx,
      { name: copyName(wf.name, taken), description: wf.description, sampleInput: wf.sampleInput, graph: version.graph },
      { duplicateOf: workflowId },
    );
  });
}

export async function renameWorkflow(ctx: Ctx, workflowId: string, input: { name?: unknown; description?: unknown }) {
  requireRole(ctx, 'edit');
  const name = cleanName(input.name);
  const description = input.description === undefined ? undefined : cleanDescription(input.description);
  return tx(ctx, async (t) => {
    const [wf] = await t
      .update(schema.workflows)
      .set({ name, ...(description === undefined ? {} : { description }), updatedAt: new Date() })
      .where(eq(schema.workflows.id, workflowId))
      .returning();
    if (!wf) throw new ApiError(404, 'Workflow not found.');
    await audit(t, ctx, 'workflow.renamed', workflowId, { name });
    return wf;
  });
}

export async function deleteWorkflow(ctx: Ctx, workflowId: string) {
  requireRole(ctx, 'edit');
  return tx(ctx, async (t) => {
    const [wf] = await t.select().from(schema.workflows).where(eq(schema.workflows.id, workflowId)).for('update');
    if (!wf) throw new ApiError(404, 'Workflow not found.');
    if (await isDemoWorkspace(t, ctx)) {
      const [first] = await t
        .select({ createdBy: schema.workflowVersions.createdBy })
        .from(schema.workflowVersions)
        .where(and(eq(schema.workflowVersions.workflowId, workflowId), eq(schema.workflowVersions.version, 1)));
      if (!first?.createdBy) throw new ApiError(403, 'This workflow is an example of the demo workspace. You cannot delete it.');
    }
    const active = await t
      .select({ id: schema.runs.id })
      .from(schema.runs)
      .where(and(eq(schema.runs.workflowId, workflowId), inArray(schema.runs.status, ['queued', 'running', 'waiting'])))
      .limit(1);
    if (active.length > 0) throw new ApiError(409, 'This workflow has a run in progress. Cancel the run or wait until it stops, then delete the workflow.');
    const others = await t
      .select({ name: schema.workflows.name, graph: schema.workflowVersions.graph })
      .from(schema.workflows)
      .innerJoin(
        schema.workflowVersions,
        and(eq(schema.workflowVersions.workflowId, schema.workflows.id), eq(schema.workflowVersions.version, schema.workflows.currentVersion)),
      )
      .where(ne(schema.workflows.id, workflowId));
    const users = others.filter((o) => o.graph.nodes.some((n) => n.type === 'subworkflow' && n.config.workflowId === workflowId));
    if (users.length > 0) {
      const names = users.slice(0, 3).map((u) => `"${u.name}"`).join(', ');
      throw new ApiError(409, `A sub-workflow node in ${names}${users.length > 3 ? ' and other workflows' : ''} runs this workflow. Remove that node first, then delete the workflow.`);
    }
    await t.delete(schema.workflows).where(eq(schema.workflows.id, workflowId));
    await audit(t, ctx, 'workflow.deleted', workflowId, { name: wf.name });
    return { id: workflowId };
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
  const hasCode = graph.nodes.some((n) => n.type === 'code');
  if (requests.length === 0 && !hasCode) return;
  if (hasCode && !codeNodesEnabled()) {
    throw new ApiError(403, 'Code nodes are off. They are available only in a self-hosted installation that has the code runner.');
  }
  await requireExternal(t, ctx);
  const known = new Set((await t.select({ id: schema.connections.id }).from(schema.connections)).map((c) => c.id));
  for (const node of requests) {
    if (node.config.connectionId && !known.has(node.config.connectionId)) {
      throw new ApiError(400, `The node "${node.name}" uses a connection that does not exist.`);
    }
  }
  const secrets = graph.nodes.flatMap((n) => (n.type === 'code' ? n.config.secrets.map((secret) => ({ node: n.name, ...secret })) : []));
  if (secrets.length === 0) return;
  const keys = new Set((await t.select({ id: schema.providerKeys.id }).from(schema.providerKeys)).map((k) => k.id));
  for (const secret of secrets) {
    if (secret.kind === 'connection' && !known.has(secret.id)) {
      throw new ApiError(400, `The node "${secret.node}" uses a connection that does not exist for the secret ${secret.name}.`);
    }
    if (secret.kind === 'model' && !keys.has(secret.id)) {
      throw new ApiError(400, `The node "${secret.node}" uses a model key that does not exist for the secret ${secret.name}.`);
    }
  }
}

async function checkSubworkflows(t: TenantTx, workflowId: string | null, graph: WorkflowGraph) {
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

const VERSION_LIST_MAX = 200;

export async function listVersions(ctx: Ctx, workflowId: string) {
  requireRole(ctx, 'read');
  return tx(ctx, async (t) => {
    const [wf] = await t
      .select({ currentVersion: schema.workflows.currentVersion })
      .from(schema.workflows)
      .where(eq(schema.workflows.id, workflowId));
    if (!wf) throw new ApiError(404, 'Workflow not found.');
    const versions = await t
      .select({
        version: schema.workflowVersions.version,
        createdAt: schema.workflowVersions.createdAt,
        createdBy: schema.users.name,
        nodes: sql<number>`jsonb_array_length(${schema.workflowVersions.graph}->'nodes')`.mapWith(Number),
      })
      .from(schema.workflowVersions)
      .leftJoin(schema.users, eq(schema.users.id, schema.workflowVersions.createdBy))
      .where(eq(schema.workflowVersions.workflowId, workflowId))
      .orderBy(desc(schema.workflowVersions.version))
      .limit(VERSION_LIST_MAX);
    return { currentVersion: wf.currentVersion, versions };
  });
}

export async function getVersion(ctx: Ctx, workflowId: string, version: number) {
  requireRole(ctx, 'read');
  if (!Number.isInteger(version) || version < 1) throw new ApiError(400, 'The version must be a whole number, 1 or more.');
  return tx(ctx, async (t) => {
    const [row] = await t
      .select({ version: schema.workflowVersions.version, graph: schema.workflowVersions.graph, createdAt: schema.workflowVersions.createdAt })
      .from(schema.workflowVersions)
      .where(and(eq(schema.workflowVersions.workflowId, workflowId), eq(schema.workflowVersions.version, version)));
    if (!row) throw new ApiError(404, 'Version not found.');
    return row;
  });
}

export async function exportWorkflow(ctx: Ctx, workflowId: string) {
  const { workflow, version } = await getWorkflow(ctx, workflowId);
  return {
    format: WORKFLOW_FORMAT,
    name: workflow.name,
    description: workflow.description,
    sampleInput: workflow.sampleInput,
    graph: version.graph,
  };
}

