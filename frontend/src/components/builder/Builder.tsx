'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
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
import { demoOnlyProblems, isFlowNode, type NodeType, type WorkflowGraph, type WorkflowNode } from '@switchyard/shared';
import { useRun } from '@/lib/use-run';
import {
  codeTools,
  connectionProblem,
  defaultNode,
  duplicateNodes,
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
import { NODE_DRAG_TYPE, NodePalette } from './NodePalette';
import { NodeSettings } from './NodeSettings';
import { RunPanel, type PanelTab } from './RunPanel';
import { TimelineLane } from './TimelineLane';
import { VersionHistory } from './VersionHistory';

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
  codeNodes: boolean;
};

type Engine = 'checking' | 'ready' | 'waking' | 'offline';

const HISTORY_LIMIT = 100;

type Clip = { nodes: EditorNode[]; edges: EditorEdge[] };

function inField(target: EventTarget | null): boolean {
  const el = target instanceof HTMLElement ? target : null;
  return Boolean(el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)));
}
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

function BuilderInner({ workflowId, graph, version: initialVersion, sampleInput, latestRunId, canEdit, canApprove, tools, models, connections, workflows, external, demo, codeNodes }: Props) {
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
  const [flowState, setFlowState] = useState<WorkflowGraph['state']>(graph.state);
  const [saved, setSaved] = useState(() => JSON.stringify(toGraph(toFlowNodes(graph), toFlowEdges(graph), graph.state)));
  const [historyOpen, setHistoryOpen] = useState(false);
  const [version, setVersion] = useState(initialVersion);
  const [saving, setSaving] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(() => canEdit && graph.nodes.length <= 1);
  const [paletteFocus, setPaletteFocus] = useState(false);
  const [past, setPast] = useState<{ stack: string[]; index: number }>(() => ({ stack: [saved], index: 0 }));
  const clipboard = useRef<Clip | null>(null);
  const showPalette = canEdit && paletteOpen;

  const current = useMemo(() => toGraph(layout, links, flowState), [layout, links, flowState]);
  const currentJson = useMemo(() => JSON.stringify(current), [current]);
  const dirty = currentJson !== saved;
  const problems = useMemo(() => graphProblems(current), [current]);
  const runProblems = useMemo(() => (demo ? [] : demoOnlyProblems(current)), [demo, current]);
  const positions = useMemo(() => Object.fromEntries(layout.map((n) => [n.id, n.position])), [layout]);
  const executable = useMemo(() => current.nodes.filter(isFlowNode), [current.nodes]);
  const allTools = useMemo(() => [...codeTools(current.nodes), ...tools], [current.nodes, tools]);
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
    const timer = setTimeout(() => setNotice(undefined), 6000);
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

  const checkpoint = useCallback(() => {
    setPast((cur) => {
      if (cur.stack[cur.index] === currentJson) return cur;
      const stack = [...cur.stack.slice(0, cur.index + 1), currentJson].slice(-HISTORY_LIMIT);
      return { stack, index: stack.length - 1 };
    });
  }, [currentJson]);

  const onConnect = useCallback(
    (conn: Connection) => {
      checkpoint();
      setLinks((cur) => {
        const edge = edgeFromConnection(conn, layout, cur);
        return edge ? [...cur, edge] : cur;
      });
    },
    [layout, checkpoint],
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

  function addNode(type: NodeType, at?: { x: number; y: number }) {
    if (isEntry(type) && hasEntry) return setNotice('The workflow already has a start node. Delete it to add a different one.');
    const rect = canvasRef.current?.getBoundingClientRect();
    const center = rect ? flow.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }) : { x: 0, y: 0 };
    const pos = at ?? freeSpot(layout, { x: Math.round(center.x - 100), y: Math.round(center.y - 28) });
    checkpoint();
    const node = withModel(defaultNode(type, nextNodeId(type, layout), pos, tools), demo ? undefined : models[0]?.id);
    setLayout((cur) => [...cur.map((n) => (n.selected ? { ...n, selected: false } : n)), { ...toFlowNode(node), selected: true }]);
    setLinks((cur) => cur.map((e) => (e.selected ? { ...e, selected: false } : e)));
    setTab('Node settings');
  }

  function addFromPalette(type: NodeType) {
    addNode(type);
    if (window.matchMedia('(max-width: 768px)').matches) setPaletteOpen(false);
  }

  function onDragOver(e: DragEvent<HTMLDivElement>) {
    if (!canEdit || !e.dataTransfer.types.includes(NODE_DRAG_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    const type = e.dataTransfer.getData(NODE_DRAG_TYPE) as NodeType;
    if (!canEdit || !(type in kindLabel)) return;
    e.preventDefault();
    const point = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    addNode(type, { x: Math.round(point.x - 100), y: Math.round(point.y - 28) });
  }

  function insertCopy(source: EditorNode[], sourceEdges: EditorEdge[], offset: { x: number; y: number }) {
    const copy = duplicateNodes(source, sourceEdges, layout, offset);
    if (copy.skipped > 0) setNotice('A workflow has one start node. The copy does not include the start node.');
    if (copy.nodes.length === 0) return;
    checkpoint();
    setLayout((cur) => [...cur.map((n) => (n.selected ? { ...n, selected: false } : n)), ...copy.nodes]);
    setLinks((cur) => [...cur.map((e) => (e.selected ? { ...e, selected: false } : e)), ...copy.edges]);
  }

  function duplicateSelection() {
    if (canEdit && selected.length > 0) insertCopy(selected, links, { x: 40, y: 40 });
  }

  function copySelection() {
    if (selected.length === 0) return;
    const ids = new Set(selected.map((n) => n.id));
    clipboard.current = { nodes: selected, edges: links.filter((e) => ids.has(e.source) && ids.has(e.target)) };
    setNotice(selected.length === 1 ? 'Copied 1 node.' : `Copied ${selected.length} nodes.`);
  }

  function pasteClipboard() {
    const clip = clipboard.current;
    if (!canEdit || !clip) return;
    insertCopy(clip.nodes, clip.edges, { x: 40, y: 40 });
    clipboard.current = { ...clip, nodes: clip.nodes.map((n) => ({ ...n, position: { x: n.position.x + 40, y: n.position.y + 40 } }) as EditorNode) };
  }

  function showGraph(g: WorkflowGraph) {
    setLayout(toFlowNodes(g));
    setLinks(toFlowEdges(g));
    setFlowState(g.state ?? {});
  }

  function loadVersion(g: WorkflowGraph, loaded: number) {
    checkpoint();
    showGraph(g);
    setHistoryOpen(false);
    setError(undefined);
    setNotice(
      !canEdit || loaded === version
        ? `Version ${loaded} is on the canvas.`
        : `Version ${loaded} is on the canvas. Select Save version to restore it, or Discard to go back.`,
    );
    setTimeout(() => void flow.fitView({ padding: 0.15, maxZoom: 1 }), 50);
  }

  function travel(step: -1 | 1) {
    const pending = past.stack[past.index] !== currentJson;
    const stack = pending ? [...past.stack.slice(0, past.index + 1), currentJson] : past.stack;
    const index = (pending ? stack.length - 1 : past.index) + step;
    if (index < 0 || index >= stack.length) return;
    setPast({ stack, index });
    showGraph(JSON.parse(stack[index]!) as WorkflowGraph);
  }

  const canUndo = past.index > 0 || past.stack[past.index] !== currentJson;
  const canRedo = past.index < past.stack.length - 1 && past.stack[past.index] === currentJson;

  function updateNode(next: WorkflowNode) {
    const before = layout.find((n) => n.id === next.id)?.data.node;
    setLayout((cur) => cur.map((n) => (n.id === next.id ? ({ ...n, data: { ...n.data, node: { ...next, position: n.position } } } as EditorNode) : n)));
    if (before && isRouted(before) && isRouted(next)) setLinks((cur) => remapRouterEdges(cur, before, next));
  }

  function discard() {
    showGraph(JSON.parse(saved) as WorkflowGraph);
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
    if (past.stack[past.index] === currentJson) return;
    const timer = setTimeout(checkpoint, 350);
    return () => clearTimeout(timer);
  }, [currentJson, past, checkpoint]);

  const shortcuts = useRef<(e: KeyboardEvent) => void>(() => {});
  const onShortcut = (e: KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    const key = e.key.toLowerCase();
    if (key === 's') {
      e.preventDefault();
      void save();
      return;
    }
    if (!canEdit || inField(e.target)) return;
    if (key === 'z' || key === 'y') {
      e.preventDefault();
      travel(key === 'y' || e.shiftKey ? 1 : -1);
    } else if (key === 'd') {
      e.preventDefault();
      duplicateSelection();
    } else if (key === 'c' && !window.getSelection()?.toString()) {
      copySelection();
    } else if (key === 'v' && clipboard.current) {
      e.preventDefault();
      pasteClipboard();
    }
  };

  useEffect(() => {
    shortcuts.current = onShortcut;
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => shortcuts.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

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
    setPaletteOpen(false);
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
      tools={allTools}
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
          ? 'Select a node to change its settings. Use Add node to put a new node on the canvas. Drag from an output dot to an input dot to connect two nodes. Select a node or a connection and press Delete to remove it.'
          : 'Select a node to see its settings.'}
    </p>
  );

  return (
    <div className="builder">
      <main className="builder-main">
        <div className="toolbar">
          {canEdit && (
            <div role="toolbar" aria-label="Edit the workflow" className="edit-bar">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                aria-expanded={showPalette}
                onClick={() => {
                  setPaletteFocus(true);
                  setPaletteOpen((open) => !open);
                }}
              >
                <span aria-hidden="true">+</span> Add node
              </button>
              <button type="button" className="btn btn-sm" onClick={() => travel(-1)} disabled={!canUndo} title="Undo (Ctrl+Z)">
                Undo
              </button>
              <button type="button" className="btn btn-sm" onClick={() => travel(1)} disabled={!canRedo} title="Redo (Ctrl+Shift+Z)">
                Redo
              </button>
              <button type="button" className="btn btn-sm" onClick={duplicateSelection} disabled={selected.length === 0} title="Duplicate the selected nodes (Ctrl+D)">
                Duplicate
              </button>
            </div>
          )}
          <button type="button" className="btn btn-sm" onClick={() => setHistoryOpen(true)} title="See the saved versions of this workflow">
            History
          </button>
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
          {showPalette && (
            <NodePalette
              external={external}
              codeNodes={codeNodes}
              hasEntry={hasEntry}
              focusSearch={paletteFocus}
              onAdd={addFromPalette}
              onClose={() => setPaletteOpen(false)}
            />
          )}
          <div
            ref={canvasRef}
            className="canvas"
            style={{ border: 0, borderRadius: 0 }}
            aria-label="Workflow graph"
            role="region"
            onDragOver={onDragOver}
            onDrop={onDrop}
          >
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
          {!showPalette && (
            <div className="lane-slot">
              <TimelineLane nodes={executable} positions={positions} view={view} />
            </div>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label htmlFor="run-input" style={{ fontSize: 13, fontWeight: 600 }}>Test input</label>
          <textarea id="run-input" rows={2} value={input} onChange={(e) => setInput(e.target.value)} />
        </div>
        {demo && <ChaosStrip value={chaos} onChange={setChaos} />}
      </main>

      <VersionHistory workflowId={workflowId} open={historyOpen} canEdit={canEdit} onClose={() => setHistoryOpen(false)} onLoad={loadVersion} />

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
