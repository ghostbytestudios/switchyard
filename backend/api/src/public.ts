import { eq } from 'drizzle-orm';
import { schema } from '@switchyard/db';
import type { RunStatus, StoredRunEvent } from '@switchyard/shared';
import { z } from 'zod';
import { ApiError, isUuid, requireRole, tx, type Ctx } from './context';
import { cancelRun, decideApproval, listRunEvents, listRuns, startRun } from './runs';
import { listWorkflows } from './workflows';

export const API_VERSION = 'v1';
export const WAIT_DEFAULT_MAX_SECONDS = 20;
export const WAIT_HARD_MAX_SECONDS = 300;
const WAIT_POLL_MS = 250;
const EVENT_PAGE_MAX = 500;

export type PublicApproval = { nodeId: string; name: string; message: string };

export type PublicRun = {
  id: string;
  workflowId: string;
  status: RunStatus;
  input: Record<string, unknown>;
  output: unknown;
  error: string | null;
  tokens: number;
  costUsd: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  approvals: PublicApproval[];
};

export type PublicRunSummary = Pick<PublicRun, 'id' | 'status' | 'tokens' | 'costUsd' | 'createdAt' | 'finishedAt'>;

export type PublicWorkflow = { id: string; name: string; description: string; version: number; updatedAt: string };

export const runIsActive = (status: RunStatus) => status === 'queued' || status === 'running';

const iso = (value: Date | null) => (value ? value.toISOString() : null);

const startBody = z.object({
  input: z.union([z.string(), z.record(z.string(), z.unknown())]).default({}),
  seed: z.number().int().optional(),
});

const waitBody = z.object({
  wait: z.number({ error: 'wait must be a number of seconds.' }).min(0, 'wait cannot be less than 0.').max(WAIT_HARD_MAX_SECONDS, `wait cannot be more than ${WAIT_HARD_MAX_SECONDS}.`).optional(),
});

const approvalBody = z.object({
  nodeId: z.string().min(1, 'nodeId is necessary.'),
  decision: z.enum(['approved', 'rejected'], { error: 'decision must be "approved" or "rejected".' }),
  comment: z.string().max(2000).optional(),
});

function requireId(id: string, what: string) {
  if (!isUuid(id)) throw new ApiError(404, `${what} not found.`);
}

export function waitSeconds(requested: number | undefined, maxSeconds: number): number {
  if (requested === undefined || !Number.isFinite(requested) || requested <= 0) return 0;
  return Math.min(requested, Math.max(0, Math.min(maxSeconds, WAIT_HARD_MAX_SECONDS)));
}

export async function listPublicWorkflows(ctx: Ctx): Promise<PublicWorkflow[]> {
  const rows = await listWorkflows(ctx);
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description ?? '',
    version: row.currentVersion,
    updatedAt: row.updatedAt.toISOString(),
  }));
}

export async function getPublicRun(ctx: Ctx, runId: string): Promise<PublicRun> {
  requireRole(ctx, 'read');
  requireId(runId, 'Run');
  return tx(ctx, async (t) => {
    const [run] = await t.select().from(schema.runs).where(eq(schema.runs.id, runId));
    if (!run) throw new ApiError(404, 'Run not found.');
    const approvals: PublicApproval[] = [];
    if (run.status === 'waiting') {
      const snapshot = run.snapshot as { nodes?: Record<string, { status?: string }> } | null;
      const waiting = Object.entries(snapshot?.nodes ?? {})
        .filter(([, node]) => node?.status === 'waiting')
        .map(([id]) => id);
      const [version] = await t
        .select({ graph: schema.workflowVersions.graph })
        .from(schema.workflowVersions)
        .where(eq(schema.workflowVersions.id, run.versionId));
      for (const nodeId of waiting) {
        const node = version?.graph.nodes.find((item) => item.id === nodeId);
        approvals.push({
          nodeId,
          name: node?.name ?? nodeId,
          message: node?.type === 'approval' ? node.config.message : '',
        });
      }
    }
    return {
      id: run.id,
      workflowId: run.workflowId,
      status: run.status,
      input: run.input,
      output: run.output ?? null,
      error: run.error ?? null,
      tokens: run.tokens,
      costUsd: Number(run.costUsd),
      createdAt: run.createdAt.toISOString(),
      startedAt: iso(run.startedAt),
      finishedAt: iso(run.finishedAt),
      approvals,
    };
  });
}

export async function waitForPublicRun(ctx: Ctx, runId: string, seconds: number, signal?: AbortSignal): Promise<PublicRun> {
  const deadline = Date.now() + seconds * 1000;
  let run = await getPublicRun(ctx, runId);
  while (runIsActive(run.status) && Date.now() < deadline && !signal?.aborted) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(WAIT_POLL_MS, Math.max(0, deadline - Date.now()))));
    run = await getPublicRun(ctx, runId);
  }
  return run;
}

export async function startPublicRun(ctx: Ctx, workflowId: string, body: unknown): Promise<PublicRun> {
  requireId(workflowId, 'Workflow');
  const parsed = startBody.safeParse(body ?? {});
  if (!parsed.success) throw new ApiError(400, `Invalid run request: ${parsed.error.issues[0]?.message}`);
  const { input, seed } = parsed.data;
  const record = typeof input === 'string' ? { text: input } : { ...input, text: typeof input.text === 'string' ? input.text : '' };
  const started = await startRun(ctx, workflowId, { input: record, seed });
  return getPublicRun(ctx, started.id);
}

export async function startPublicRunAndWait(
  ctx: Ctx,
  workflowId: string,
  body: unknown,
  maxSeconds: number,
  signal?: AbortSignal,
): Promise<PublicRun> {
  const parsed = waitBody.safeParse(body ?? {});
  if (!parsed.success) throw new ApiError(400, `Invalid run request: ${parsed.error.issues[0]?.message}`);
  const run = await startPublicRun(ctx, workflowId, body);
  const seconds = waitSeconds(parsed.data.wait, maxSeconds);
  return seconds > 0 ? waitForPublicRun(ctx, run.id, seconds, signal) : run;
}

export async function listPublicRuns(ctx: Ctx, workflowId: string, limit = 20): Promise<PublicRunSummary[]> {
  requireId(workflowId, 'Workflow');
  const size = Math.min(Math.max(Math.trunc(limit) || 20, 1), 100);
  const rows = await listRuns(ctx, workflowId, size);
  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    tokens: row.tokens,
    costUsd: Number(row.costUsd),
    createdAt: row.createdAt.toISOString(),
    finishedAt: iso(row.finishedAt),
  }));
}

export async function listPublicRunEvents(
  ctx: Ctx,
  runId: string,
  after = 0,
  limit = EVENT_PAGE_MAX,
): Promise<{ events: StoredRunEvent[]; next: number; done: boolean }> {
  const run = await getPublicRun(ctx, runId);
  const size = Math.min(Math.max(Math.trunc(limit) || EVENT_PAGE_MAX, 1), EVENT_PAGE_MAX);
  const start = Math.max(Math.trunc(after) || 0, 0);
  const events = await listRunEvents(ctx, runId, start, size);
  const next = events.at(-1)?.id ?? start;
  return { events, next, done: !runIsActive(run.status) && run.status !== 'waiting' && events.length < size };
}

export async function cancelPublicRun(ctx: Ctx, runId: string): Promise<PublicRun> {
  requireId(runId, 'Run');
  await cancelRun(ctx, runId);
  return getPublicRun(ctx, runId);
}

export async function decidePublicApproval(ctx: Ctx, runId: string, body: unknown): Promise<PublicRun> {
  requireId(runId, 'Run');
  const parsed = approvalBody.safeParse(body ?? {});
  if (!parsed.success) throw new ApiError(400, parsed.error.issues[0]?.message ?? 'Invalid approval request.');
  await decideApproval(ctx, runId, parsed.data.nodeId, parsed.data.decision, parsed.data.comment);
  return getPublicRun(ctx, runId);
}
