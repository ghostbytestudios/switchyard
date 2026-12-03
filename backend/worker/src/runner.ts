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

const tools = createToolRegistry(builtinTools);

/**
 * Executes (or resumes) one run: load it, stream its events into run_events,
 * save the snapshot. Each database write is its own short tenant-scoped
 * transaction, so the frontend sees events while the run is still going.
 */
export async function processRun(db: Db, tenantId: string, runId: string) {
  const loaded = await withTenant(db, tenantId, async (t) => {
    const [run] = await t.select().from(schema.runs).where(eq(schema.runs.id, runId));
    if (!run) return null;
    const [version] = await t.select().from(schema.workflowVersions).where(eq(schema.workflowVersions.id, run.versionId));
    const approvalRows = await t.select().from(schema.approvals).where(eq(schema.approvals.runId, runId));
    const vars = await t.select().from(schema.variables);
    const [{ lastSeq } = { lastSeq: null }] = await t
      .select({ lastSeq: max(schema.runEvents.seq) })
      .from(schema.runEvents)
      .where(eq(schema.runEvents.runId, runId));
    return { run, version: version!, approvalRows, vars, lastSeq: lastSeq ?? 0 };
  });
  if (!loaded || loaded.run.status === 'cancelled' || loaded.run.status === 'succeeded') return;
  const { run, version, approvalRows, vars } = loaded;

  await withTenant(db, tenantId, (t) =>
    t.update(schema.runs).set({ status: 'running', startedAt: run.startedAt ?? new Date() }).where(eq(schema.runs.id, runId)),
  );

  // ---- event persistence: buffered, token chunks merged per flush ----------
  let seq = loaded.lastSeq;
  let buffer: RunEvent[] = [];
  let flushing: Promise<void> = Promise.resolve();
  const flush = () => {
    const batch = mergeTokens(buffer);
    buffer = [];
    if (batch.length === 0) return flushing;
    flushing = flushing.then(() =>
      withTenant(db, tenantId, async (t) => {
        await t.insert(schema.runEvents).values(
          batch.map((e) => ({
            tenantId,
            runId,
            seq: ++seq,
            type: e.type,
            nodeId: 'nodeId' in e ? e.nodeId : null,
            t: e.t,
            body: JSON.parse(redact(JSON.stringify(e))) as RunEvent,
          })),
        );
      }),
    );
    return flushing;
  };
  const flushTimer = setInterval(() => void flush(), 150);

  // ---- cancellation: the API marks the run cancelled; we notice and abort --
  const controller = new AbortController();
  const cancelPoll = setInterval(async () => {
    const [row] = await withTenant(db, tenantId, (t) =>
      t.select({ status: schema.runs.status }).from(schema.runs).where(eq(schema.runs.id, runId)),
    );
    if (row?.status === 'cancelled') controller.abort(new Error('Run cancelled'));
  }, 1000);

  const providerKeys = new Map<string, ModelProvider>();
  const providerFor = (model: string): ModelProvider => {
    if (model === 'simulated') return createSimulatedProvider({ chaos: run.chaos, sleep: sleepAbortable });
    const cached = providerKeys.get(model);
    if (cached) return cached;
    throw new ProviderNotConfiguredError(model);
  };
  await preloadProviderKeys(db, tenantId, version.graph, providerKeys);

  try {
    const result = await executeRun({
      graph: version.graph,
      input: run.input,
      vars: Object.fromEntries(vars.map((v) => [v.key, v.value])),
      snapshot: (run.snapshot as RunSnapshot | null) ?? undefined,
      approvals: Object.fromEntries(
        approvalRows.map((a) => [a.nodeId, { decision: a.decision, comment: a.comment ?? undefined } satisfies ApprovalDecision]),
      ),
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
    clearInterval(flushTimer);
    await flush();
    await withTenant(db, tenantId, (t) =>
      t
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
        .where(eq(schema.runs.id, runId)),
    );
    return result.status;
  } finally {
    clearInterval(flushTimer);
    clearInterval(cancelPoll);
    await flush().catch(() => {});
  }
}

/** Opens tenant model keys referenced by the graph. Plaintext stays in this process. */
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
    into.set(row.id, factory(apiKey, row.provider === 'anthropic' ? 'claude-sonnet-5-5' : 'default'));
  }
}

/** Consecutive token chunks from the same node become one stored event. */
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
