import { randomInt } from 'node:crypto';
import { and, asc, desc, eq, gt, sql } from 'drizzle-orm';
import { enqueueRun, RUN_CANCEL_CHANNEL, schema, type Db, type ScheduleJob } from '@switchyard/db';
import { chaosSettings, demoOnlyProblems, runRequest, type StoredRunEvent } from '@switchyard/shared';
import { ApiError, audit, requireRole, tx, type Ctx } from './context';
import { isDemoWorkspace } from './demo';

export async function startRun(ctx: Ctx, workflowId: string, body: unknown) {
  requireRole(ctx, 'run');
  const parsed = runRequest.safeParse(body);
  if (!parsed.success) throw new ApiError(400, `Invalid run request: ${parsed.error.issues[0]?.message}`);
  const { input, seed = randomInt(1, 2 ** 31 - 1), chaos } = parsed.data;

  return tx(ctx, async (t) => {
    const [wf] = await t.select().from(schema.workflows).where(eq(schema.workflows.id, workflowId));
    if (!wf) throw new ApiError(404, 'Workflow not found.');
    const [version] = await t
      .select({ id: schema.workflowVersions.id, graph: schema.workflowVersions.graph })
      .from(schema.workflowVersions)
      .where(and(eq(schema.workflowVersions.workflowId, workflowId), eq(schema.workflowVersions.version, wf.currentVersion)));
    if (!version) throw new ApiError(409, 'This workflow has no saved version.');
    const demo = await isDemoWorkspace(t, ctx);
    if (!demo) {
      const [problem] = demoOnlyProblems(version.graph);
      if (problem) throw new ApiError(400, problem);
    }
    const [run] = await t
      .insert(schema.runs)
      .values({
        tenantId: ctx.tenantId,
        workflowId,
        versionId: version.id,
        input,
        seed,
        chaos: chaosSettings.parse((demo && chaos) || {}),
        createdBy: ctx.userId,
      })
      .returning({ id: schema.runs.id, seed: schema.runs.seed });
    await enqueueRun(t, { tenantId: ctx.tenantId, runId: run!.id });
    await audit(t, ctx, 'run.started', run!.id, { workflowId, seed });
    return run!;
  });
}

export async function getRun(ctx: Ctx, runId: string) {
  requireRole(ctx, 'read');
  return tx(ctx, async (t) => {
    const [run] = await t.select().from(schema.runs).where(eq(schema.runs.id, runId));
    if (!run) throw new ApiError(404, 'Run not found.');
    return run;
  });
}

export async function listRuns(ctx: Ctx, workflowId: string, limit = 20) {
  requireRole(ctx, 'read');
  return tx(ctx, (t) =>
    t
      .select({
        id: schema.runs.id,
        status: schema.runs.status,
        tokens: schema.runs.tokens,
        costUsd: schema.runs.costUsd,
        createdAt: schema.runs.createdAt,
        finishedAt: schema.runs.finishedAt,
      })
      .from(schema.runs)
      .where(eq(schema.runs.workflowId, workflowId))
      .orderBy(desc(schema.runs.createdAt))
      .limit(limit),
  );
}

export async function listAllRuns(ctx: Ctx, limit = 50) {
  requireRole(ctx, 'read');
  return tx(ctx, (t) =>
    t
      .select({
        id: schema.runs.id,
        workflowId: schema.runs.workflowId,
        workflowName: schema.workflows.name,
        status: schema.runs.status,
        tokens: schema.runs.tokens,
        costUsd: schema.runs.costUsd,
        createdAt: schema.runs.createdAt,
        finishedAt: schema.runs.finishedAt,
      })
      .from(schema.runs)
      .innerJoin(schema.workflows, eq(schema.workflows.id, schema.runs.workflowId))
      .orderBy(desc(schema.runs.createdAt))
      .limit(limit),
  );
}

export async function listRunEvents(ctx: Ctx, runId: string, afterId = 0, limit = 500): Promise<StoredRunEvent[]> {
  requireRole(ctx, 'read');
  const rows = await tx(ctx, (t) =>
    t
      .select({ id: schema.runEvents.id, seq: schema.runEvents.seq, body: schema.runEvents.body })
      .from(schema.runEvents)
      .where(and(eq(schema.runEvents.runId, runId), gt(schema.runEvents.id, afterId)))
      .orderBy(asc(schema.runEvents.id))
      .limit(limit),
  );
  return rows.map((r) => ({ ...(r.body as object), id: r.id, seq: r.seq }) as StoredRunEvent);
}

export async function cancelRun(ctx: Ctx, runId: string) {
  requireRole(ctx, 'run');
  return tx(ctx, async (t) => {
    const [run] = await t.select({ status: schema.runs.status }).from(schema.runs).where(eq(schema.runs.id, runId));
    if (!run) throw new ApiError(404, 'Run not found.');
    if (!['queued', 'running', 'waiting'].includes(run.status)) throw new ApiError(409, `The run already ${run.status}.`);
    await t.update(schema.runs).set({ status: 'cancelled', finishedAt: new Date() }).where(eq(schema.runs.id, runId));
    await t.execute(sql`select pg_notify(${RUN_CANCEL_CHANNEL}, ${runId})`);
    await audit(t, ctx, 'run.cancelled', runId);
  });
}

export async function decideApproval(
  ctx: Ctx,
  runId: string,
  nodeId: string,
  decision: 'approved' | 'rejected',
  comment?: string,
) {
  requireRole(ctx, 'approve');
  return tx(ctx, async (t) => {
    const [run] = await t.select().from(schema.runs).where(eq(schema.runs.id, runId)).for('update');
    if (!run) throw new ApiError(404, 'Run not found.');
    if (run.status !== 'waiting') throw new ApiError(409, 'This run is not waiting for approval.');
    const snapshot = run.snapshot as { nodes?: Record<string, { status: string }>; revisions?: Record<string, number> } | null;
    const nodes = snapshot?.nodes ?? {};
    if (nodes[nodeId]?.status !== 'waiting') throw new ApiError(409, 'That step is not waiting for approval.');
    const iteration = snapshot?.revisions?.[nodeId] ?? 0;
    await t.insert(schema.approvals).values({ runId, tenantId: ctx.tenantId, nodeId, iteration, decision, comment, decidedBy: ctx.userId });
    await t.update(schema.runs).set({ status: 'queued' }).where(eq(schema.runs.id, runId));
    await enqueueRun(t, { tenantId: ctx.tenantId, runId });
    await audit(t, ctx, `approval.${decision}`, runId, { nodeId, comment });
  });
}

export async function startScheduledRun(db: Db, job: ScheduleJob) {
  const ctx: Ctx = { db, tenantId: job.tenantId, userId: null, role: 'editor', via: 'schedule' };
  const graph = await tx(ctx, async (t) => {
    const [wf] = await t
      .select({ version: schema.workflows.currentVersion })
      .from(schema.workflows)
      .where(eq(schema.workflows.id, job.workflowId));
    if (!wf) return null;
    const [row] = await t
      .select({ graph: schema.workflowVersions.graph })
      .from(schema.workflowVersions)
      .where(and(eq(schema.workflowVersions.workflowId, job.workflowId), eq(schema.workflowVersions.version, wf.version)));
    return row?.graph ?? null;
  });
  const schedule = graph?.nodes.find((n) => n.type === 'schedule');
  if (!schedule || schedule.type !== 'schedule') return null;
  return startRun(ctx, job.workflowId, { input: schedule.config.input });
}
