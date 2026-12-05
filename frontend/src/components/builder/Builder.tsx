'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Background,
  BackgroundVariant,
  Controls,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type EdgeChangeset,
  type NodeChangeset,
  type OnConnectEnd,
} from '@xyflow/react';
import { demoOnlyProblems, type NodeType, type WorkflowGraph, type WorkflowNode } from '@switchyard/shared';
import { useRun } from '@/lib/use-run';
import {
  connectionProblem,
  defaultNode,
  edgeFromConnection,
  graphProblems,
  isEntry,
  isRouted,
  kindLabel,
  nextNodeId,
  remapRouterEdges,
  toFlowEdges,
  toFlowNode,
  toFlowNodes,
  toGraph,
  type EditorEdge,
  type EditorNode,
  type ConnectionOption,
  type WorkflowOption,
  type ModelOption,
  type ToolOption,
} from '@/lib/graph-edit';
import { ChaosStrip, type ChaosForm } from './ChaosStrip';
import { nodeTypes } from './FlowNode';
import { NodeSettings } from './NodeSettings';
import { RunPanel, type PanelTab } from './RunPanel';
import { TimelineLane } from './TimelineLane';
import { NodeIcon } from '../icons';

type Props = {
  workflowId: string;
  graph: WorkflowGraph;
  version: number;
  sampleInput: { text: string };
  latestRunId: string | null;
  canEdit: boolean;
  canApprove: boolean;
  tools: ToolOption[];
  models: ModelOption[];
  connections: ConnectionOption[];
  workflows: WorkflowOption[];
  external: boolean;
  demo: boolean;
};

type Engine = 'checking' | 'ready' | 'waking' | 'offline';

const addable: NodeType[] = ['trigger', 'schedule', 'agent', 'tool', 'http', 'router', 'model_router', 'foreach', 'loop', 'subworkflow', 'approval', 'output', 'note'];
const deleteKeys = ['Backspace', 'Delete'];

function freeSpot(nodes: EditorNode[], start: { x: number; y: number }) {
  const clear = (x: number, y: number) => nodes.every((n) => Math.abs(n.position.x - x) >= 220 || Math.abs(n.position.y - y) >= 76);
  for (let ring = 0; ring < 8; ring++) {
    for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]] as const) {
      const x = start.x + dx * 240 * ring;
      const y = start.y + dy * 90 * ring;
      if (clear(x, y)) return { x, y };
    }
  }
  return start;
}

function withModel(node: WorkflowNode, model: string | undefined): WorkflowNode {
  if (!model) return node;
  if (node.type === 'agent') return { ...node, config: { ...node.config, model } };
  if (node.type === 'model_router') return { ...node, config: { ...node.config, model } };
  return node;
}

export function Builder(props: Props) {
  return (
    <ReactFlowProvider>
      <BuilderInner {...props} />
    </ReactFlowProvider>
  );
}

function BuilderInner({ workflowId, graph, version: initialVersion, sampleInput, latestRunId, canEdit, canApprove, tools, models, connections, workflows, external, demo }: Props) {
  const router = useRouter();
  const flow = useReactFlow<EditorNode, EditorEdge>();
  const canvasRef = useRef<HTMLDivElement>(null);
  const [runId, setRunId] = useState<string | null>(latestRunId);
  const view = useRun(runId);
  const [input, setInput] = useState(sampleInput.text);
  const [chaos, setChaos] = useState<ChaosForm>({ failureRate: 0.1, malformedRate: 0.05, maxLatency: 900, seed: 4812 });
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [engine, setEngine] = useState<Engine>('checking');
  const [tab, setTab] = useState<PanelTab>('Output');
  const [layout, setLayout] = useState<EditorNode[]>(() => toFlowNodes(graph));
  const [links, setLinks] = useState<EditorEdge[]>(() => toFlowEdges(graph));
  const [saved, setSaved] = useState(() => JSON.stringify(toGraph(toFlowNodes(graph), toFlowEdges(graph), graph.state)));
  const [version, setVersion] = useState(initialVersion);
  const [saving, setSaving] = useState(false);

  const current = useMemo(() => toGraph(layout, links, graph.state), [layout, links, graph.state]);
  const currentJson = useMemo(() => JSON.stringify(current), [current]);
  const dirty = currentJson !== saved;
  const problems = useMemo(() => graphProblems(current), [current]);
  const runProblems = useMemo(() => (demo ? [] : demoOnlyProblems(current)), [demo, current]);
  const positions = useMemo(() => Object.fromEntries(layout.map((n) => [n.id, n.position])), [layout]);
  const executable = useMemo(() => current.nodes.filter((n) => n.type !== 'note'), [current.nodes]);
  const hasEntry = current.nodes.some((n) => isEntry(n.type));
  const selected = layout.filter((n) => n.selected);
  const selectedNode = selected.length === 1 ? selected[0]!.data.node : undefined;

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

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  const nodes = useMemo<EditorNode[]>(
    () => layout.map((n) => ({ ...n, data: { ...n.data, view: view.nodes[n.id] } }) as EditorNode),
    [layout, view.nodes],
  );

  const kinds = useMemo(() => new Map(layout.map((n) => [n.id, n.data.node.type])), [layout]);

  const edges = useMemo<EditorEdge[]>(
    () =>
      links.map((e) => {
        const src = view.nodes[e.source]?.status;
        const tgt = view.nodes[e.target]?.status;
        const onError = e.data?.when === 'error';
        const from = onError ? 'failed' : 'done';
        const skipped = src === 'skipped' || tgt === 'skipped' || (onError && src === 'done');
        const flowing = src === from && tgt === 'running';
        const done = src === from && (tgt === 'done' || tgt === 'waiting' || tgt === 'failed');
        const loop = e.data?.loop === true;
        const base = skipped ? 'var(--line-muted)' : flowing ? 'var(--accent)' : done ? 'var(--ok)' : 'var(--line-muted)';
        const stroke = loop && !skipped && !flowing && !done ? 'var(--warn)' : base;
        return {
          ...e,
          label: loop ? (kinds.get(e.source) === 'approval' ? 'revise' : 'next') : onError ? 'on error' : (e.data?.route ?? e.data?.when),
          className: flowing ? 'flowing' : undefined,
          style: { stroke, strokeDasharray: skipped ? '2 5' : loop ? '4 4' : undefined },
          labelStyle: { fill: loop ? 'var(--warn)' : done ? 'var(--ok)' : 'var(--muted)', fontSize: 11 },
          labelBgStyle: { fill: 'var(--bg-sunk)' },
        };
      }),
    [links, view.nodes, kinds],
  );

  const onNodesChange = useCallback((changes: NodeChangeset<EditorNode>) => setLayout((cur) => changes.applyTo(cur)), []);
  const onEdgesChange = useCallback((changes: EdgeChangeset<EditorEdge>) => setLinks((cur) => changes.applyTo(cur)), []);

  const onConnect = useCallback(
    (conn: Connection) =>
      setLinks((cur) => {
        const edge = edgeFromConnection(conn, layout, cur);
        return edge ? [...cur, edge] : cur;
      }),
    [layout],
  );

  const isValidConnection = useCallback(
    (conn: Connection | EditorEdge) => connectionProblem({ source: conn.source, target: conn.target, sourceHandle: conn.sourceHandle ?? null }, layout, links) === null,
    [layout, links],
  );

  const onConnectEnd = useCallback<OnConnectEnd>(
    (_event, state) => {
      if (!('fromNode' in state) || !state.fromNode || !state.toNode || state.isValid !== false) return;
      setNotice(connectionProblem({ source: state.fromNode.id, target: state.toNode.id, sourceHandle: state.fromHandle?.id ?? null }, layout, links) ?? undefined);
    },
    [layout, links],
  );

  function addNode(type: NodeType) {
    const rect = canvasRef.current?.getBoundingClientRect();
    const center = rect ? flow.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }) : { x: 0, y: 0 };
    const pos = freeSpot(layout, { x: Math.round(center.x - 100), y: Math.round(center.y - 28) });
    const node = withModel(defaultNode(type, nextNodeId(type, layout), pos, tools), demo ? undefined : models[0]?.id);
    setLayout((cur) => [...cur.map((n) => (n.selected ? { ...n, selected: false } : n)), { ...toFlowNode(node), selected: true }]);
    setLinks((cur) => cur.map((e) => (e.selected ? { ...e, selected: false } : e)));
    setTab('Node settings');
  }

  function updateNode(next: WorkflowNode) {
    const before = layout.find((n) => n.id === next.id)?.data.node;
    setLayout((cur) => cur.map((n) => (n.id === next.id ? ({ ...n, data: { ...n.data, node: { ...next, position: n.position } } } as EditorNode) : n)));
    if (before && isRouted(before) && isRouted(next)) setLinks((cur) => remapRouterEdges(cur, before, next));
  }

  function discard() {
    const g = JSON.parse(saved) as WorkflowGraph;
    setLayout(toFlowNodes(g));
    setLinks(toFlowEdges(g));
    setError(undefined);
  }

  const save = useCallback(async () => {
    if (!canEdit || !dirty || saving || problems.length > 0) return;
    setSaving(true);
    setError(undefined);
    try {
      const res = await fetch(`/api/workflows/${workflowId}`, { method: 'PUT', body: JSON.stringify({ graph: current }) });
      const body = await res.json();
      if (!res.ok) return setError(body.error);
      setSaved(currentJson);
      setVersion(body.version);
      router.refresh();
    } finally {
      setSaving(false);
    }
  }, [canEdit, dirty, saving, problems.length, workflowId, current, currentJson, router]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void save();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [save]);

  async function run() {
    setError(undefined);
    const res = await fetch(`/api/workflows/${workflowId}/runs`, {
      method: 'POST',
      body: JSON.stringify(
        demo
          ? {
              input: { text: input },
              seed: chaos.seed,
              chaos: {
                failureRate: chaos.failureRate,
                malformedRate: chaos.malformedRate,
                latencyMs: [Math.min(100, chaos.maxLatency), chaos.maxLatency],
              },
            }
          : { input: { text: input } },
      ),
    });
    const body = await res.json();
    if (!res.ok) return setError(body.error);
    setRunId(body.id);
    setTab('Output');
  }

  async function decide(nodeId: string, decision: 'approved' | 'rejected', comment: string) {
    const res = await fetch(`/api/runs/${runId}/approvals`, { method: 'POST', body: JSON.stringify({ nodeId, decision, comment }) });
    if (!res.ok) setError((await res.json()).error);
  }

  async function cancel() {
    const res = await fetch(`/api/runs/${runId}`, { method: 'DELETE' });
    if (!res.ok) setError((await res.json()).error);
  }

  const settings = selectedNode ? (
    <NodeSettings
      key={selectedNode.id}
      node={selectedNode}
      tools={tools}
      models={models}
      connections={connections}
      workflows={workflows}
      canEdit={canEdit}
      demo={demo}
      onChange={updateNode}
      onDelete={() => void flow.deleteElements({ nodes: [{ id: selectedNode.id }] })}
    />
  ) : (
    <p className="muted" style={{ margin: 0 }}>
      {selected.length > 1
        ? `${selected.length} nodes are selected. Select one node to change its settings.`
        : canEdit
          ? 'Select a node to change its settings. Drag from an output dot to an input dot to connect two nodes. Select a node or a connection and press Delete to remove it.'
          : 'Select a node to see its settings.'}
    </p>
  );

  return (
    <div className="builder">
      <main className="builder-main">
        <div className="toolbar">
          {canEdit && (
            <div role="toolbar" aria-label="Add a node" className="add-bar">
              <span className="muted" style={{ fontSize: 13, marginRight: 4 }}>Add</span>
              {addable.filter((type) => external || type !== 'http').map((type) => {
                const blocked = isEntry(type) && hasEntry;
                return (
                  <button
                    key={type}
                    type="button"
                    className="btn btn-sm add-btn"
                    disabled={blocked}
                    title={blocked ? 'The workflow already has a start node. Delete it to add a different one.' : `Add a ${kindLabel[type].toLowerCase()} node`}
                    onClick={() => addNode(type)}
                  >
                    <NodeIcon type={type} size={14} />
                    {kindLabel[type]}
                  </button>
                );
              })}
            </div>
          )}
          <div className="toolbar-end">
            <span className="pill muted" aria-live="polite">
              {engine === 'ready' ? 'Engine ready' : engine === 'offline' ? 'Engine offline: start the worker' : 'Engine warming up…'}
            </span>
            {canEdit && (
              <span className="save-state" aria-live="polite" data-dirty={dirty || undefined}>
                {saving ? 'Saving…' : dirty ? 'Unsaved changes' : `Saved as v${version}`}
              </span>
            )}
            {canEdit && dirty && (
              <button type="button" className="btn btn-sm" onClick={discard} disabled={saving}>
                Discard
              </button>
            )}
            {canEdit && (
              <button
                type="button"
                className="btn"
                onClick={save}
                disabled={!dirty || saving || problems.length > 0}
                title={problems.length > 0 ? 'Fix the problems below before you save.' : 'Save as a new version (Ctrl+S)'}
              >
                Save version
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary"
              onClick={run}
              disabled={!canEdit || !input.trim() || dirty || runProblems.length > 0}
              title={dirty ? 'Save the changes first. A run uses the saved version.' : runProblems.length > 0 ? 'Fix the problems below before you run the workflow.' : undefined}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 4l14 8-14 8z" /></svg>
              Run workflow
            </button>
          </div>
        </div>
        {error && <p className="error" role="alert" style={{ margin: 0 }}>{error}</p>}
        {canEdit && dirty && problems.length > 0 && (
          <ul className="problems" aria-label="Problems to fix before you save">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}

        {runProblems.length > 0 && (
          <ul className="problems" aria-label="Problems to fix before you run the workflow">
            {runProblems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}

        <div className="canvas-wrap">
          <div ref={canvasRef} className="canvas" style={{ border: 0, borderRadius: 0 }} aria-label="Workflow graph" role="region">
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              onConnectEnd={onConnectEnd}
              isValidConnection={isValidConnection}
              onNodeClick={() => setTab('Node settings')}
              fitView
              fitViewOptions={{ padding: 0.15, maxZoom: 1 }}
              minZoom={0.2}
              proOptions={{ hideAttribution: true }}
              nodesConnectable={canEdit}
              nodesDraggable={canEdit}
              edgesFocusable={canEdit}
              deleteKeyCode={canEdit ? deleteKeys : null}
            >
              <Background variant={BackgroundVariant.Dots} gap={16} size={1} color="#262c38" />
              <Controls showInteractive={false} position="bottom-left" />
            </ReactFlow>
            {notice && (
              <p className="canvas-notice" role="status">
                {notice}
              </p>
            )}
          </div>
          <div className="lane-slot">
            <TimelineLane nodes={executable} positions={positions} view={view} />
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label htmlFor="run-input" style={{ fontSize: 13, fontWeight: 600 }}>Test input</label>
          <textarea id="run-input" rows={2} value={input} onChange={(e) => setInput(e.target.value)} />
        </div>
        {demo && <ChaosStrip value={chaos} onChange={setChaos} />}
      </main>

      <RunPanel
        runId={runId}
        view={view}
        nodes={executable}
        canApprove={canApprove}
        onDecide={decide}
        onCancel={cancel}
        tab={tab}
        onTab={setTab}
        settings={settings}
        demo={demo}
      />
    </div>
  );
}
