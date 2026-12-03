'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  ReactFlow,
  ReactFlowProvider,
  type Edge,
  type NodeChangeset,
} from '@xyflow/react';
import type { WorkflowGraph } from '@switchyard/shared';
import { useRun } from '@/lib/use-run';
import { ChaosStrip, type ChaosForm } from './ChaosStrip';
import { nodeTypes, type NoteNode, type SyNode } from './FlowNode';
import { RunPanel } from './RunPanel';
import { TimelineLane } from './TimelineLane';

type Props = {
  workflowId: string;
  graph: WorkflowGraph;
  sampleInput: { text: string };
  latestRunId: string | null;
  canRun: boolean;
  canApprove: boolean;
};

type Engine = 'checking' | 'ready' | 'waking' | 'offline';

export function Builder(props: Props) {
  return (
    <ReactFlowProvider>
      <BuilderInner {...props} />
    </ReactFlowProvider>
  );
}

function BuilderInner({ workflowId, graph, sampleInput, latestRunId, canRun, canApprove }: Props) {
  const [runId, setRunId] = useState<string | null>(latestRunId);
  const view = useRun(runId);
  const [input, setInput] = useState(sampleInput.text);
  const [chaos, setChaos] = useState<ChaosForm>({ failureRate: 0.1, malformedRate: 0.05, maxLatency: 900, seed: 4812 });
  const [error, setError] = useState<string>();
  const [engine, setEngine] = useState<Engine>('checking');
  // React Flow owns layout (position, measured size, selection); run status is merged in on render.
  const [layout, setLayout] = useState<(SyNode | NoteNode)[]>(() =>
    graph.nodes.map((node) => ({ id: node.id, type: node.type === 'note' ? 'note' : 'sy', position: node.position, data: { node } }) as SyNode | NoteNode),
  );
  const positions = useMemo(() => Object.fromEntries(layout.map((n) => [n.id, n.position])), [layout]);

  // Wake the worker (it sleeps on free hosting) as soon as the builder opens.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      for (let i = 0; i < 30 && !cancelled; i++) {
        const res = await fetch('/api/worker/wake').catch(() => null);
        if (res?.ok) return setEngine('ready');
        setEngine('waking');
        await new Promise((r) => setTimeout(r, 3000));
      }
      if (!cancelled) setEngine('offline');
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const executable = graph.nodes.filter((n) => n.type !== 'note');

  const nodes = useMemo<(SyNode | NoteNode)[]>(
    () => layout.map((n) => ({ ...n, data: { ...n.data, view: view.nodes[n.id] } }) as SyNode | NoteNode),
    [layout, view.nodes],
  );

  const edges = useMemo<Edge[]>(
    () =>
      graph.edges.map((e) => {
        const src = view.nodes[e.source]?.status;
        const tgt = view.nodes[e.target]?.status;
        const skipped = src === 'skipped' || tgt === 'skipped';
        const flowing = src === 'done' && tgt === 'running';
        const done = src === 'done' && (tgt === 'done' || tgt === 'waiting' || tgt === 'failed');
        const stroke = skipped ? 'var(--line-muted)' : flowing ? 'var(--accent)' : done ? 'var(--ok)' : 'var(--line-muted)';
        return {
          id: e.id,
          source: e.source,
          target: e.target,
          label: e.route ?? e.when,
          className: flowing ? 'flowing' : undefined,
          style: { stroke, strokeDasharray: skipped ? '2 5' : undefined },
          labelStyle: { fill: done ? 'var(--ok)' : 'var(--muted)', fontSize: 11 },
          labelBgStyle: { fill: 'var(--bg-sunk)' },
        };
      }),
    [graph.edges, view.nodes],
  );

  const onNodesChange = useCallback(
    (changes: NodeChangeset<SyNode | NoteNode>) => setLayout((current) => changes.applyTo(current)),
    [],
  );

  async function run() {
    setError(undefined);
    const res = await fetch(`/api/workflows/${workflowId}/runs`, {
      method: 'POST',
      body: JSON.stringify({
        input: { text: input },
        seed: chaos.seed,
        chaos: {
          failureRate: chaos.failureRate,
          malformedRate: chaos.malformedRate,
          latencyMs: [Math.min(100, chaos.maxLatency), chaos.maxLatency],
        },
      }),
    });
    const body = await res.json();
    if (!res.ok) return setError(body.error);
    setRunId(body.id);
  }

  async function decide(nodeId: string, decision: 'approved' | 'rejected', comment: string) {
    const res = await fetch(`/api/runs/${runId}/approvals`, { method: 'POST', body: JSON.stringify({ nodeId, decision, comment }) });
    if (!res.ok) setError((await res.json()).error);
  }

  async function cancel() {
    const res = await fetch(`/api/runs/${runId}`, { method: 'DELETE' });
    if (!res.ok) setError((await res.json()).error);
  }

  return (
    <div className="builder">
      <main className="builder-main">
        <div className="toolbar">
          <span className="pill muted" aria-live="polite">
            {engine === 'ready' ? 'Engine ready' : engine === 'offline' ? 'Engine offline: start the worker' : 'Engine warming up…'}
          </span>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-primary" onClick={run} disabled={!canRun || !input.trim()}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 4l14 8-14 8z" /></svg>
              Run workflow
            </button>
          </div>
        </div>
        {error && <p className="error" role="alert" style={{ margin: 0 }}>{error}</p>}

        <div style={{ display: 'flex', flex: 1, minHeight: 560, border: '1px solid var(--line)', borderRadius: 10, overflow: 'hidden' }}>
          <div className="canvas" style={{ border: 0, borderRadius: 0 }} aria-label="Workflow graph" role="region">
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              onNodesChange={onNodesChange}
              fitView
              fitViewOptions={{ padding: 0.15 }}
              proOptions={{ hideAttribution: true }}
              nodesConnectable={false}
            >
              <Background variant={BackgroundVariant.Dots} gap={16} size={1} color="#262c38" />
              <Controls showInteractive={false} position="bottom-left" />
            </ReactFlow>
          </div>
          <div style={{ position: 'relative', flex: '0 0 300px' }}>
            <TimelineLane nodes={executable} positions={positions} view={view} />
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label htmlFor="run-input" style={{ fontSize: 13, fontWeight: 600 }}>Test input</label>
          <textarea id="run-input" rows={2} value={input} onChange={(e) => setInput(e.target.value)} />
        </div>
        <ChaosStrip value={chaos} onChange={setChaos} />
      </main>

      <RunPanel runId={runId} view={view} nodes={executable} canApprove={canApprove} onDecide={decide} onCancel={cancel} />
    </div>
  );
}
