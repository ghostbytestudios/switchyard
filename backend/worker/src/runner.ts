import { eq, max } from 'drizzle-orm';
import { schema, withTenant, type Db } from '@switchyard/db';
import {
  builtinTools,
  byokProviders,
  createSimulatedProvider,
  createToolRegistry,
  executeRun,
  ProviderNotConfiguredError,
  type ApprovalDecision,
  type RunSnapshot,
} from '@switchyard/engine';
import { loadPrivateKey, open, redact, type SealedSecret } from '@switchyard/keyvault';
import type { ModelProvider, RunEvent } from '@switchyard/shared';
import { watchCancel } from './cancellation';
import { emitTimings, mark, newTimings, since } from './metrics';

const tools = createToolRegistry(builtinTools);

const FLUSH_MS = Number(process.env.WORKER_FLUSH_MS ?? 300);

export async function processRun(db: Db, tenantId: string, runId: string) {
  const timings = newTimings();
  const runStart = mark();

  const loadStart = mark();
  timings.txCount += 1;
  const loaded = await withTenant(db, tenantId, async (t) => {
    const [run] = await t.select().from(schema.runs).where(eq(schema.runs.id, runId));
    if (!run) return null;
    if (run.status === 'cancelled' || run.status === 'succeeded') return { skip: true as const };
    const [version] = await t.select().from(schema.workflowVersions).where(eq(schema.workflowVersions.id, run.versionId));
    const approvalRows = await t.select().from(schema.approvals).where(eq(schema.approvals.runId, runId));
    const vars = await t.select().from(schema.variables);
    const [{ lastSeq } = { lastSeq: null }] = await t
      .select({ lastSeq: max(schema.runEvents.seq) })
      .from(schema.runEvents)
      .where(eq(schema.runEvents.runId, runId));
    await t
      .update(schema.runs)
      .set({ status: 'running', startedAt: run.startedAt ?? new Date() })
      .where(eq(schema.runs.id, runId));
    return { run, version: version!, approvalRows, vars, lastSeq: lastSeq ?? 0 };
  });
  timings.loadMs = since(loadStart);
  if (!loaded || 'skip' in loaded) return;
  const { run, version, approvalRows, vars } = loaded;

  let seq = loaded.lastSeq;
  const toRow = (e: RunEvent) => ({
    tenantId,
    runId,
    seq: ++seq,
    type: e.type,
    nodeId: 'nodeId' in e ? e.nodeId : null,
    t: e.t,
    body: JSON.parse(redact(JSON.stringify(e))) as RunEvent,
  });

  let buffer: RunEvent[] = [];
  let flushing: Promise<void> = Promise.resolve();
  const flush = () => {
    const batch = mergeTokens(buffer);
    buffer = [];
    if (batch.length === 0) return flushing;
    timings.eventCount += batch.length;
    flushing = flushing.then(async () => {
      const flushStart = mark();
      timings.txCount += 1;
      try {
        await withTenant(db, tenantId, async (t) => {
          await t.insert(schema.runEvents).values(batch.map(toRow));
        });
      } finally {
        timings.flushMs += since(flushStart);
        timings.flushCount += 1;
      }
    });
    return flushing;
  };
  const flushTimer = setInterval(() => void flush(), FLUSH_MS);

  const controller = new AbortController();
  const unwatch = await watchCancel(runId, controller);

  let providerMs = 0;
  const timedSleep = async (ms: number, signal?: AbortSignal) => {
    const sleepStart = mark();
    try {
      await sleepAbortable(ms, signal);
    } finally {
      providerMs += since(sleepStart);
    }
  };

  const providerKeys = new Map<string, ModelProvider>();
  const providerFor = (model: string): ModelProvider => {
    if (model === 'simulated') return createSimulatedProvider({ chaos: run.chaos, sleep: timedSleep });
    const cached = providerKeys.get(model);
    if (cached) return cached;
    throw new ProviderNotConfiguredError(model);
  };
  await preloadProviderKeys(db, tenantId, version.graph, providerKeys);

  try {
    const engineStart = mark();
    const result = await executeRun({
      graph: version.graph,
      input: run.input,
      vars: Object.fromEntries(vars.map((v) => [v.key, v.value])),
      snapshot: (run.snapshot as RunSnapshot | null) ?? undefined,
      approvals: latestApprovals(approvalRows),
      seed: run.seed,
      chaos: run.chaos,
      providerFor,
      tools,
      tenantId,
      signal: controller.signal,
      onEvent: (e) => {
        buffer.push(e);
      },
    });
    timings.engineMs = since(engineStart);

    clearInterval(flushTimer);
    await flushing;
    const finalBatch = mergeTokens(buffer);
    buffer = [];

    const finalizeStart = mark();
    timings.txCount += 1;
    await withTenant(db, tenantId, async (t) => {
      if (finalBatch.length > 0) {
        timings.eventCount += finalBatch.length;
        await t.insert(schema.runEvents).values(finalBatch.map(toRow));
        timings.flushCount += 1;
      }
      await t
        .update(schema.runs)
        .set({
          status: result.status,
          snapshot: result.snapshot,
          output: result.output ?? null,
          error: result.error ?? null,
          tokens: result.tokens,
          costUsd: String(result.costUsd),
          finishedAt: result.status === 'waiting' ? null : new Date(),
        })
        .where(eq(schema.runs.id, runId));
    });
    timings.statusMs += since(finalizeStart);
    return result.status;
  } finally {
    clearInterval(flushTimer);
    unwatch();
    await flush().catch(() => {});
    timings.providerMs = providerMs;
    timings.totalMs = since(runStart);
    emitTimings(runId, timings);
  }
}

async function preloadProviderKeys(
  db: Db,
  tenantId: string,
  graph: { nodes: { type: string; config: unknown }[] },
  into: Map<string, ModelProvider>,
) {
  const ids = new Set(
    graph.nodes.flatMap((n) => (n.type === 'agent' ? [(n.config as { model: string }).model] : [])).filter((m) => m !== 'simulated'),
  );
  if (ids.size === 0) return;
  const privateKey = process.env.KEYVAULT_PRIVATE_KEY;
  if (!privateKey) throw new Error('KEYVAULT_PRIVATE_KEY is not set on the worker.');
  const rows = await withTenant(db, tenantId, (t) => t.select().from(schema.providerKeys));
  for (const row of rows) {
    if (!ids.has(row.id)) continue;
    const factory = byokProviders[row.provider];
    if (!factory) throw new ProviderNotConfiguredError(row.provider);
    const apiKey = open(row.sealed as SealedSecret, loadPrivateKey(privateKey), tenantId);
    into.set(row.id, factory(apiKey, row.model ?? '', { baseUrl: row.baseUrl ?? undefined }));
  }
}

function latestApprovals(
  rows: { nodeId: string; iteration: number; decision: 'approved' | 'rejected'; comment: string | null }[],
): Record<string, ApprovalDecision> {
  const out: Record<string, ApprovalDecision> = {};
  for (const row of rows) {
    const current = out[row.nodeId];
    if (current && (current.iteration ?? 0) >= row.iteration) continue;
    out[row.nodeId] = { decision: row.decision, comment: row.comment ?? undefined, iteration: row.iteration };
  }
  return out;
}

export function mergeTokens(events: RunEvent[]): RunEvent[] {
  const out: RunEvent[] = [];
  for (const e of events) {
    const prev = out.at(-1);
    if (e.type === 'node.token' && prev?.type === 'node.token' && prev.nodeId === e.nodeId) {
      out[out.length - 1] = { ...prev, text: prev.text + e.text };
    } else {
      out.push(e);
    }
  }
  return out;
}

function sleepAbortable(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (ms <= 0) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  });
}
