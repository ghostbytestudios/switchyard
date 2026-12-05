import type { Connection, Edge, Node, XYPosition } from '@xyflow/react';
import {
  GraphError,
  canFail,
  defaultCode,
  isLoopType,
  isCodeTool,
  isFlowNode,
  validateGraph,
  workflowGraph,
  type NodeOf,
  type NodeType,
  type WorkflowEdge,
  type WorkflowGraph,
  type WorkflowNode,
} from '@switchyard/shared';
import type { NodeView } from './run-state';

export type FlowNodeData = { node: WorkflowNode; view?: NodeView };
export type SyNode = Node<FlowNodeData, 'sy'>;
export type NoteNode = Node<FlowNodeData, 'note'>;
export type EditorNode = SyNode | NoteNode;
export type EdgeData = { route?: string; when?: 'approved' | 'rejected' | 'error'; loop?: boolean };
export type EditorEdge = Edge<EdgeData>;
export type ToolOption = { name: string; description: string };

export function codeTools(nodes: WorkflowNode[]): ToolOption[] {
  return nodes.flatMap((n) => (n.type === 'code' && n.config.tool ? [{ name: n.config.tool.name, description: n.config.tool.description }] : []));
}

export type ConnectionOption = { id: string; name: string; host: string };
export type WorkflowOption = { id: string; name: string };
export type ModelOption = { id: string; label: string; provider: string; model: string | null };
export type SourceHandle = { id: string | null; label?: string };

export const codeLanguageLabel: Record<NodeOf<'code'>['config']['language'], string> = { python: 'Python', javascript: 'JavaScript', typescript: 'TypeScript' };

export const kindLabel: Record<NodeType, string> = {
  trigger: 'Trigger',
  schedule: 'Schedule',
  agent: 'Agent',
  tool: 'Tool',
  http: 'HTTP request',
  router: 'Router',
  model_router: 'Model router',
  foreach: 'For each',
  loop: 'Loop until',
  subworkflow: 'Sub-workflow',
  code: 'Code',
  approval: 'Approval',
  output: 'Output',
  note: 'Note',
};

export const isEntry = (type: NodeType) => type === 'trigger' || type === 'schedule';

export const nodeCategories = ['Start', 'AI', 'Tools and data', 'Logic', 'People', 'Output and notes'] as const;
export type NodeCategory = (typeof nodeCategories)[number];
export type CatalogEntry = { category: NodeCategory; description: string; keywords: string };

export const nodeCatalog: Record<NodeType, CatalogEntry> = {
  trigger: { category: 'Start', description: 'Starts the workflow when you run it or when a webhook calls it.', keywords: 'start manual webhook api' },
  schedule: { category: 'Start', description: 'Starts the workflow at set times.', keywords: 'start cron timer time interval' },
  agent: { category: 'AI', description: 'A model reads a prompt, can use tools and writes an answer.', keywords: 'llm model prompt chat ai' },
  model_router: { category: 'AI', description: 'A model selects one of the routes.', keywords: 'llm classify branch ai condition' },
  tool: { category: 'Tools and data', description: 'Runs one tool with the arguments that you set.', keywords: 'function custom mcp call' },
  http: { category: 'Tools and data', description: 'Sends one HTTP request to an API.', keywords: 'api rest request connection url fetch' },
  code: { category: 'Tools and data', description: 'Runs your Python, JavaScript or TypeScript code in the sandbox. It can be a tool for agents.', keywords: 'python javascript typescript script function langchain sandbox custom' },
  router: { category: 'Logic', description: 'Selects a route with conditions.', keywords: 'if switch condition branch filter' },
  foreach: { category: 'Logic', description: 'Runs a group of nodes one time for each item of a list.', keywords: 'loop iterate list items batch' },
  loop: { category: 'Logic', description: 'Repeats a group of nodes until a condition is true.', keywords: 'repeat while until iterate' },
  subworkflow: { category: 'Logic', description: 'Runs a different workflow as one step.', keywords: 'call execute flow nested' },
  approval: { category: 'People', description: 'Stops the run until a person approves or rejects.', keywords: 'human review wait checkpoint' },
  output: { category: 'Output and notes', description: 'Writes the final output of the run.', keywords: 'result end reply response' },
  note: { category: 'Output and notes', description: 'A text note on the canvas. The run ignores it.', keywords: 'comment sticky text' },
};

export type PaletteGroup = { category: NodeCategory; types: NodeType[] };

export function paletteGroups(query: string, external: boolean, codeNodes = false): PaletteGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const types = (Object.keys(nodeCatalog) as NodeType[]).filter((type) => {
    if (type === 'http' && !external) return false;
    if (type === 'code' && !codeNodes) return false;
    const entry = nodeCatalog[type];
    const text = `${kindLabel[type]} ${type} ${entry.category} ${entry.description} ${entry.keywords}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return nodeCategories
    .map((category) => ({ category, types: types.filter((type) => nodeCatalog[type].category === category) }))
    .filter((group) => group.types.length > 0);
}

const ROUTE_PREFIX = 'route:';

export function toFlowNode(node: WorkflowNode): EditorNode {
  return { id: node.id, type: node.type === 'note' ? 'note' : 'sy', position: node.position, data: { node } } as EditorNode;
}

export function toFlowNodes(graph: WorkflowGraph): EditorNode[] {
  return graph.nodes.map(toFlowNode);
}

const ERROR_HANDLE = 'error';
const errorHandle: SourceHandle = { id: ERROR_HANDLE, label: 'on error' };

function handleOf(source: WorkflowNode | undefined, edge: WorkflowEdge): string | null {
  if (edge.when === 'error') return ERROR_HANDLE;
  if (edge.loop && source?.type !== 'approval') return null;
  if (source && (isRouted(source) || isLoopType(source.type))) return edge.route === undefined ? null : `${ROUTE_PREFIX}${edge.route}`;
  if (source?.type === 'approval') return edge.when ?? 'approved';
  return null;
}

export function toFlowEdges(graph: WorkflowGraph): EditorEdge[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  return graph.edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    sourceHandle: handleOf(byId.get(e.source), e),
    data: { route: e.route, when: e.when, loop: e.loop },
  }));
}

export function toGraph(nodes: EditorNode[], edges: EditorEdge[], state: WorkflowGraph['state']): WorkflowGraph {
  return {
    nodes: nodes.map((n) => ({ ...n.data.node, position: { x: Math.round(n.position.x), y: Math.round(n.position.y) } })),
    edges: edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      ...(e.data?.route !== undefined ? { route: e.data.route } : {}),
      ...(e.data?.when !== undefined ? { when: e.data.when } : {}),
      ...(e.data?.loop ? { loop: true } : {}),
    })),
    state,
  };
}

export type RoutedNode = NodeOf<'router'> | NodeOf<'model_router'>;

export function isRouted(node: WorkflowNode): node is RoutedNode {
  return node.type === 'router' || node.type === 'model_router';
}

export function routeNames(node: RoutedNode): string[] {
  return [...new Set([...node.config.routes.map((r) => r.route), node.config.defaultRoute])];
}

export function sourceHandles(node: WorkflowNode): SourceHandle[] {
  switch (node.type) {
    case 'router':
    case 'model_router': {
      const routes = routeNames(node).map((r) => ({ id: `${ROUTE_PREFIX}${r}`, label: r === node.config.defaultRoute ? `${r} (default)` : r }));
      return canFail(node.type) ? [...routes, errorHandle] : routes;
    }
    case 'approval':
      return [
        { id: 'approved', label: 'approved' },
        { id: 'rejected', label: 'rejected' },
      ];
    case 'foreach':
    case 'loop':
      return [
        { id: `${ROUTE_PREFIX}each`, label: 'each' },
        { id: `${ROUTE_PREFIX}done`, label: 'done' },
      ];
    case 'output':
    case 'note':
      return [];
    default:
      if (isCodeTool(node)) return [];
      return canFail(node.type) ? [{ id: null }, errorHandle] : [{ id: null }];
  }
}

export function hasTarget(node: WorkflowNode): boolean {
  return !isEntry(node.type) && isFlowNode(node);
}

function edgeData(source: WorkflowNode, handle: string | null | undefined, loop = false): EdgeData {
  if (handle === ERROR_HANDLE && canFail(source.type)) return { when: 'error' };
  if (loop && source.type !== 'approval') return { loop: true };
  if ((isRouted(source) || isLoopType(source.type)) && handle?.startsWith(ROUTE_PREFIX)) return { route: handle.slice(ROUTE_PREFIX.length) };
  if (source.type === 'approval') {
    const when = handle === 'rejected' ? 'rejected' : 'approved';
    return loop ? { when, loop: true } : { when };
  }
  return {};
}

function reaches(edges: Pick<EditorEdge, 'source' | 'target'>[], from: string, to: string): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const e of edges) if (e.source === id) stack.push(e.target);
  }
  return false;
}

function backEdge(target: string, source: string, edges: EditorEdge[]): boolean {
  return reaches(edges.filter((e) => !e.data?.loop), target, source);
}

function isLoopConnection(source: WorkflowNode, target: WorkflowNode, handle: string | null | undefined, back: boolean): boolean {
  if (!back) return false;
  if (source.type === 'approval') return handle === 'rejected';
  return isLoopType(target.type) && (handle ?? null) === null;
}

export function connectionProblem(
  conn: Pick<Connection, 'source' | 'target' | 'sourceHandle'>,
  nodes: EditorNode[],
  edges: EditorEdge[],
): string | null {
  const source = nodes.find((n) => n.id === conn.source)?.data.node;
  const target = nodes.find((n) => n.id === conn.target)?.data.node;
  if (!source || !target) return 'Both ends must be nodes.';
  if (source.id === target.id) return 'A node cannot connect to itself.';
  if (isCodeTool(source) || isCodeTool(target)) return 'A code node that is a tool for agents cannot have connections.';
  if (!hasTarget(target)) return `A ${kindLabel[target.type].toLowerCase()} node cannot have an input.`;
  if (sourceHandles(source).length === 0) return `A ${kindLabel[source.type].toLowerCase()} node cannot have an output.`;
  const back = backEdge(target.id, source.id, edges);
  const loop = isLoopConnection(source, target, conn.sourceHandle, back);
  const data = edgeData(source, conn.sourceHandle, loop);
  const duplicate = edges.some(
    (e) =>
      e.source === source.id &&
      e.target === target.id &&
      e.data?.route === data.route &&
      e.data?.when === data.when &&
      Boolean(e.data?.loop) === Boolean(data.loop),
  );
  if (duplicate) return 'These nodes are already connected.';
  if (back && !loop && isLoopType(target.type)) return 'Connect the loop edge from the main output of the last node in the body.';
  if (back && !loop) return 'This connection makes a cycle. Go back only to a for-each node or a loop node, or from the rejected output of an approval node.';
  return null;
}

export function edgeFromConnection(conn: Connection, nodes: EditorNode[], edges: EditorEdge[]): EditorEdge | null {
  if (connectionProblem(conn, nodes, edges)) return null;
  const source = nodes.find((n) => n.id === conn.source)!.data.node;
  const target = nodes.find((n) => n.id === conn.target)!.data.node;
  const back = backEdge(conn.target!, conn.source!, edges);
  const loop = isLoopConnection(source, target, conn.sourceHandle, back);
  const data = edgeData(source, conn.sourceHandle, loop);
  const taken = new Set(edges.map((e) => e.id));
  const base = `e_${conn.source}_${conn.target}`;
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}_${i}`;
  return { id, source: conn.source, target: conn.target, sourceHandle: conn.sourceHandle ?? null, data };
}

export function nextNodeId(type: NodeType, nodes: Pick<EditorNode, 'id'>[]): string {
  const taken = new Set(nodes.map((n) => n.id));
  for (let i = 1; ; i++) {
    const id = `${type}_${i}`;
    if (!taken.has(id)) return id;
  }
}

export type Duplicate = { nodes: EditorNode[]; edges: EditorEdge[]; skipped: number };

export function duplicateNodes(source: EditorNode[], edges: EditorEdge[], existing: EditorNode[], offset: XYPosition = { x: 40, y: 40 }): Duplicate {
  const hasEntry = existing.some((n) => isEntry(n.data.node.type));
  const copied = source.filter((n) => !(hasEntry && isEntry(n.data.node.type)));
  const ids = new Map<string, string>();
  const nodes: EditorNode[] = [];
  for (const item of copied) {
    const node = item.data.node;
    const id = nextNodeId(node.type, [...existing, ...nodes]);
    ids.set(item.id, id);
    const position = { x: Math.round(item.position.x + offset.x), y: Math.round(item.position.y + offset.y) };
    const name = node.type === 'note' ? node.name : `${node.name.replace(/ copy$/, '').slice(0, 75)} copy`;
    const copy = { ...structuredClone(node), id, name, position } as WorkflowNode;
    nodes.push({ ...toFlowNode(copy), selected: true });
  }
  const taken = new Set(edges.map((e) => e.id));
  const added: EditorEdge[] = [];
  for (const edge of edges) {
    const from = ids.get(edge.source);
    const to = ids.get(edge.target);
    if (!from || !to) continue;
    const base = `e_${from}_${to}`;
    let id = base;
    for (let i = 2; taken.has(id); i++) id = `${base}_${i}`;
    taken.add(id);
    added.push({ id, source: from, target: to, sourceHandle: edge.sourceHandle ?? null, data: edge.data ? { ...edge.data } : {} });
  }
  return { nodes, edges: added, skipped: source.length - copied.length };
}

export function defaultNode(type: NodeType, id: string, position: XYPosition, tools: ToolOption[]): WorkflowNode {
  const base = { id, name: type === 'http' ? 'New HTTP request' : `New ${kindLabel[type].toLowerCase()}`, position };
  const retry = { retries: 2, timeoutMs: 20_000 };
  switch (type) {
    case 'trigger':
      return { ...base, type, config: { kind: 'manual' } };
    case 'schedule':
      return { ...base, type, config: { cron: '0 9 * * 1-5', timezone: 'UTC', input: { text: '' } } };
    case 'agent':
      return {
        ...base,
        type,
        config: {
          persona: 'generic',
          instructions: '',
          prompt: '{{ $input.text }}',
          tools: [],
          model: 'simulated',
          retries: 2,
          timeoutMs: 20_000,
          writeState: {},
        },
      };
    case 'tool':
      return { ...base, type, config: { tool: tools[0]?.name ?? '', args: {}, retries: 2, timeoutMs: 10_000, writeState: {} } };
    case 'http':
      return { ...base, type, config: { method: 'GET', url: 'https://', headers: {}, body: '', retries: 2, timeoutMs: 20_000, writeState: {} } };
    case 'router':
      return { ...base, type, config: { value: '{{ $state.category }}', routes: [{ route: 'billing', equals: 'billing' }], defaultRoute: 'other' } };
    case 'model_router':
      return {
        ...base,
        type,
        config: {
          ...retry,
          model: 'simulated',
          instructions: '',
          input: '{{ $input.text }}',
          routes: [
            { route: 'billing', description: 'Invoices, refunds and charges' },
            { route: 'technical', description: 'Errors, outages and login problems' },
          ],
          defaultRoute: 'other',
          writeState: {},
        },
      };
    case 'foreach':
      return { ...base, name: 'For each item', type, config: { items: '{{ $input.items }}', maxItems: 50 } };
    case 'loop':
      return { ...base, name: 'Repeat until done', type, config: { match: 'all', until: [{ value: '{{ $state.done }}', op: 'equals', compare: 'true' }], maxIterations: 5 } };
    case 'subworkflow':
      return { ...base, name: 'Run a workflow', type, config: { workflowId: '', input: '{{ $input }}', maxItems: 50, concurrency: 1, writeState: {} } };
    case 'code':
      return { ...base, name: 'Run code', type, config: { language: 'python', code: defaultCode.python, packages: [], secrets: [], retries: 0, timeoutMs: 60_000, memoryMb: 512, writeState: {} } };
    case 'approval':
      return { ...base, type, config: { message: 'Review before continuing', role: 'approver', maxRevisions: 1 } };
    case 'output':
      return { ...base, type, config: { template: '{{ $state }}' } };
    case 'note':
      return { ...base, name: 'Note', type, config: { text: 'Write a note.' } };
  }
}

export function remapRouterEdges(edges: EditorEdge[], before: RoutedNode, after: RoutedNode): EditorEdge[] {
  const renames = new Map<string, string>();
  before.config.routes.forEach((r, i) => {
    const next = after.config.routes[i];
    if (next && next.route !== r.route) renames.set(r.route, next.route);
  });
  if (before.config.defaultRoute !== after.config.defaultRoute && !renames.has(before.config.defaultRoute)) {
    const stillRoute = after.config.routes.some((r) => r.route === before.config.defaultRoute);
    if (!stillRoute) renames.set(before.config.defaultRoute, after.config.defaultRoute);
  }
  const valid = new Set(routeNames(after));
  return edges.flatMap((e) => {
    if (e.source !== after.id || e.data?.route === undefined) return [e];
    const route = renames.get(e.data.route) ?? e.data.route;
    if (!valid.has(route)) return [];
    if (route === e.data.route) return [e];
    return [{ ...e, sourceHandle: `${ROUTE_PREFIX}${route}`, data: { ...e.data, route } }];
  });
}

export function graphProblems(graph: WorkflowGraph): string[] {
  const parsed = workflowGraph.safeParse(graph);
  if (!parsed.success) {
    return parsed.error.issues.slice(0, 5).map((issue) => {
      const [scope, index, ...rest] = issue.path;
      if (scope === 'nodes' && typeof index === 'number') {
        const node = graph.nodes[index];
        const field = rest.filter((p) => typeof p === 'string').join('.');
        return `${node?.name ?? 'A node'}${field ? ` (${field})` : ''}: ${issue.message}`;
      }
      return issue.message;
    });
  }
  try {
    validateGraph(parsed.data);
    return [];
  } catch (err) {
    if (err instanceof GraphError) return [err.message];
    throw err;
  }
}
