import { describe, expect, it } from 'vitest';
import type { NodeOf, WorkflowGraph } from '@switchyard/shared';
import {
  codeTools,
  connectionProblem,
  defaultNode,
  duplicateNodes,
  edgeFromConnection,
  graphProblems,
  hasTarget,
  nextNodeId,
  nodeCatalog,
  nodeCategories,
  paletteGroups,
  remapRouterEdges,
  sourceHandles,
  toFlowEdges,
  toFlowNodes,
  toGraph,
  type EditorNode,
} from '../src/lib/graph-edit';

const tools = [{ name: 'kb.search', description: 'Search' }];
const at = { x: 0, y: 0 };

const graph: WorkflowGraph = {
  state: { category: null },
  nodes: [
    defaultNode('trigger', 'start', at, tools),
    { ...(defaultNode('router', 'pick', at, tools) as NodeOf<'router'>), config: { value: '{{ $input.text }}', routes: [{ route: 'a', equals: 'a' }], defaultRoute: 'b' } },
    defaultNode('approval', 'gate', at, tools),
    defaultNode('agent', 'writer', at, tools),
    defaultNode('output', 'done', at, tools),
    defaultNode('note', 'note_1', at, tools),
  ],
  edges: [
    { id: 'e1', source: 'start', target: 'pick' },
    { id: 'e2', source: 'pick', target: 'gate', route: 'a' },
    { id: 'e3', source: 'pick', target: 'writer', route: 'b' },
    { id: 'e4', source: 'gate', target: 'done', when: 'approved' },
    { id: 'e5', source: 'gate', target: 'writer', when: 'rejected' },
    { id: 'e6', source: 'writer', target: 'done' },
  ],
};

const conn = (source: string, target: string, sourceHandle: string | null = null) => ({ source, target, sourceHandle, targetHandle: null });

describe('graph editor model', () => {
  it('round-trips a graph through React Flow nodes and edges', () => {
    const nodes = toFlowNodes(graph);
    const edges = toFlowEdges(graph);
    expect(edges.find((e) => e.id === 'e2')?.sourceHandle).toBe('route:a');
    expect(edges.find((e) => e.id === 'e5')?.sourceHandle).toBe('rejected');
    expect(nodes.find((n) => n.id === 'note_1')?.type).toBe('note');
    expect(toGraph(nodes, edges, graph.state)).toEqual(graph);
  });

  it('gives routers one output per route and approvals two outputs', () => {
    expect(sourceHandles(graph.nodes[1]!).map((h) => h.id)).toEqual(['route:a', 'route:b']);
    expect(sourceHandles(graph.nodes[2]!).map((h) => h.id)).toEqual(['approved', 'rejected']);
    expect(sourceHandles(graph.nodes[4]!)).toEqual([]);
  });

  it('accepts the starter graph and every default node config', () => {
    expect(graphProblems(graph)).toEqual([]);
    for (const type of ['schedule', 'tool'] as const) {
      const g = { ...graph, nodes: [...graph.nodes, defaultNode(type, `${type}_1`, at, tools)] };
      expect(graphProblems(g).join()).not.toMatch(/\(config/);
    }
  });

  it('reports the entry node rule and node field errors', () => {
    const twoEntries = { ...graph, nodes: [...graph.nodes, defaultNode('schedule', 'schedule_1', at, tools)] };
    expect(graphProblems(twoEntries)).toEqual(['The workflow needs exactly one trigger or schedule node.']);
    const badCron = { ...graph, nodes: [defaultNode('schedule', 'start', at, tools), ...graph.nodes.slice(1)] };
    (badCron.nodes[0] as NodeOf<'schedule'>).config.cron = '';
    expect(graphProblems(badCron)[0]).toMatch(/^New schedule \(config\.cron\): A schedule needs a cron expression\./);
  });

  it('refuses self links, inputs into the entry node, duplicates and cycles', () => {
    const nodes = toFlowNodes(graph);
    const edges = toFlowEdges(graph);
    expect(connectionProblem(conn('writer', 'writer'), nodes, edges)).toMatch(/itself/);
    expect(connectionProblem(conn('writer', 'start'), nodes, edges)).toMatch(/cannot have an input/);
    expect(connectionProblem(conn('writer', 'note_1'), nodes, edges)).toMatch(/cannot have an input/);
    expect(connectionProblem(conn('done', 'writer'), nodes, edges)).toMatch(/cannot have an output/);
    expect(connectionProblem(conn('writer', 'done'), nodes, edges)).toMatch(/already connected/);
    expect(connectionProblem(conn('writer', 'gate'), nodes, edges)).toMatch(/cycle/);
    expect(connectionProblem(conn('pick', 'done', 'route:a'), nodes, edges)).toBeNull();
  });

  it('makes edges that carry the route or decision of their output', () => {
    const nodes = toFlowNodes(graph);
    const edges = toFlowEdges(graph);
    expect(edgeFromConnection(conn('pick', 'done', 'route:b'), nodes, edges)).toMatchObject({ id: 'e_pick_done', data: { route: 'b' } });
    expect(edgeFromConnection(conn('gate', 'writer', 'approved'), nodes, edges)).toMatchObject({ data: { when: 'approved' } });
    expect(edgeFromConnection(conn('writer', 'start'), nodes, edges)).toBeNull();
  });

  it('keeps router edges in step when routes are renamed or removed', () => {
    const before = graph.nodes[1] as NodeOf<'router'>;
    const edges = toFlowEdges(graph);
    const renamed = { ...before, config: { ...before.config, routes: [{ route: 'alpha', equals: 'a' }] } };
    const out = remapRouterEdges(edges, before, renamed);
    expect(out.find((e) => e.id === 'e2')).toMatchObject({ sourceHandle: 'route:alpha', data: { route: 'alpha' } });
    const newDefault = { ...before, config: { ...before.config, defaultRoute: 'other' } };
    expect(remapRouterEdges(edges, before, newDefault).find((e) => e.id === 'e3')?.data?.route).toBe('other');
    const withSecond = { ...before, config: { ...before.config, routes: [...before.config.routes, { route: 'c', equals: 'c' }] } };
    const withC = [...edges, { id: 'ec', source: 'pick', target: 'done', sourceHandle: 'route:c', data: { route: 'c' } }];
    expect(remapRouterEdges(withC, withSecond, before).some((e) => e.id === 'ec')).toBe(false);
  });

  it('allows a loop edge from an approval rejected output back to an earlier node', () => {
    const nodes = toFlowNodes(graph);
    const edges = toFlowEdges(graph);
    expect(connectionProblem(conn('gate', 'pick', 'rejected'), nodes, edges)).toBeNull();
    const edge = edgeFromConnection(conn('gate', 'pick', 'rejected'), nodes, edges);
    expect(edge).toMatchObject({ data: { when: 'rejected', loop: true } });
  });

  it('keeps a back edge a cycle unless it is an approval rejected loop', () => {
    const nodes = toFlowNodes(graph);
    const edges = toFlowEdges(graph);
    expect(connectionProblem(conn('gate', 'pick', 'approved'), nodes, edges)).toMatch(/cycle/);
    expect(connectionProblem(conn('writer', 'gate'), nodes, edges)).toMatch(/cycle/);
  });

  it('round-trips a loop edge and accepts the graph', () => {
    const looped: WorkflowGraph = { ...graph, edges: [...graph.edges, { id: 'loop1', source: 'gate', target: 'pick', when: 'rejected', loop: true }] };
    const edges = toFlowEdges(looped);
    expect(edges.find((e) => e.id === 'loop1')?.data?.loop).toBe(true);
    expect(toGraph(toFlowNodes(looped), edges, looped.state)).toEqual(looped);
    expect(graphProblems(looped)).toEqual([]);
  });

  it('gives new nodes the first free id', () => {
    const nodes = [{ id: 'agent_1' }, { id: 'agent_3' }] as EditorNode[];
    expect(nextNodeId('agent', nodes)).toBe('agent_2');
    expect(nextNodeId('tool', nodes)).toBe('tool_1');
  });
});

describe('error branch', () => {
  const nodes = toFlowNodes({
    state: {},
    nodes: [defaultNode('trigger', 'start', at, tools), defaultNode('tool', 'call', at, tools), defaultNode('output', 'fine', at, tools), defaultNode('output', 'rescue', at, tools)],
    edges: [],
  });

  it('gives an error output to a node that can fail', () => {
    expect(sourceHandles(defaultNode('tool', 'call', at, tools)).map((h) => h.id)).toEqual([null, 'error']);
    expect(sourceHandles(defaultNode('trigger', 'start', at, tools)).map((h) => h.id)).toEqual([null]);
  });

  it('makes an error edge from the error output and keeps it through a save', () => {
    const edge = edgeFromConnection({ source: 'call', target: 'rescue', sourceHandle: 'error', targetHandle: null }, nodes, []);
    expect(edge?.data).toEqual({ when: 'error' });
    const saved = toGraph(nodes, [edge!], {});
    expect(saved.edges[0]).toMatchObject({ source: 'call', target: 'rescue', when: 'error' });
    expect(toFlowEdges(saved)[0]?.sourceHandle).toBe('error');
  });

  it('reports an error edge from a node that cannot fail', () => {
    const graph = toGraph(nodes, [], {});
    graph.edges = [
      { id: 'e1', source: 'start', target: 'call' },
      { id: 'e2', source: 'start', target: 'rescue', when: 'error' },
    ];
    expect(graphProblems(graph)).toEqual(['Edge e2 is an error branch, but its source node has no error output.']);
  });
});

describe('for-each node', () => {
  const nodes = toFlowNodes({
    state: {},
    nodes: [
      defaultNode('trigger', 'start', at, tools),
      defaultNode('foreach', 'each', at, tools),
      defaultNode('agent', 'work', at, tools),
      defaultNode('router', 'pick', at, tools),
      defaultNode('output', 'end', at, tools),
    ],
    edges: [],
  });
  const connect = (source: string, target: string, sourceHandle: string | null, edges: ReturnType<typeof toFlowEdges>) =>
    edgeFromConnection({ source, target, sourceHandle, targetHandle: null }, nodes, edges);

  it('has an each output and a done output', () => {
    expect(sourceHandles(defaultNode('foreach', 'each', at, tools)).map((h) => h.id)).toEqual(['route:each', 'route:done']);
  });

  it('makes a loop edge from the last body node back to the node', () => {
    const first = connect('each', 'work', 'route:each', [])!;
    expect(first.data).toEqual({ route: 'each' });
    const back = connect('work', 'each', null, [first])!;
    expect(back.data).toEqual({ loop: true });
    const done = connect('each', 'end', 'route:done', [first, back])!;
    const graph = toGraph(nodes, [{ id: 'e0', source: 'start', target: 'each', data: {} }, first, back, done], {});
    expect(graphProblems({ ...graph, nodes: graph.nodes.filter((n) => n.id !== 'pick') })).toEqual([]);
    expect(toFlowEdges(graph).find((e) => e.id === back.id)?.sourceHandle).toBeNull();
  });

  it('refuses a loop edge from an output that is not the main output', () => {
    const first = connect('each', 'pick', 'route:each', [])!;
    expect(connectionProblem({ source: 'pick', target: 'each', sourceHandle: 'route:billing' }, nodes, [first])).toBe(
      'Connect the loop edge from the main output of the last node in the body.',
    );
  });

  it('reports a body that has no loop edge', () => {
    const graph = toGraph(
      nodes.filter((n) => n.id !== 'pick'),
      [
        { id: 'e0', source: 'start', target: 'each', data: {} },
        { id: 'e1', source: 'each', target: 'work', data: { route: 'each' } },
      ],
      {},
    );
    expect(graphProblems(graph)).toEqual(['"For each item" needs one loop edge from the last node of its body back to "For each item".']);
  });
});

describe('sub-workflow nodes', () => {
  const call = defaultNode('subworkflow', 'sub', at, tools) as NodeOf<'subworkflow'>;
  const nodes = toFlowNodes({ state: {}, nodes: [defaultNode('trigger', 'start', at, tools), call, defaultNode('output', 'done', at, tools)], edges: [] });
  const links = [
    { id: 'e0', source: 'start', target: 'sub', data: {} },
    { id: 'e1', source: 'sub', target: 'done', data: {} },
  ];

  it('has a main output and an error output', () => {
    expect(sourceHandles(call).map((h) => h.id)).toEqual([null, 'error']);
  });

  it('reports a node that has no workflow', () => {
    expect(graphProblems(toGraph(nodes, links, {}))).toEqual(['Run a workflow (config.workflowId): Select a workflow.']);
  });

  it('accepts a node that has a workflow', () => {
    const ready = toFlowNodes({ state: {}, nodes: [defaultNode('trigger', 'start', at, tools), { ...call, config: { ...call.config, workflowId: 'wf-1' } }, defaultNode('output', 'done', at, tools)], edges: [] });
    expect(graphProblems(toGraph(ready, links, {}))).toEqual([]);
  });
});

describe('the node palette', () => {
  const typesOf = (query: string, external = true, codeNodes = true) => paletteGroups(query, external, codeNodes).flatMap((g) => g.types);

  it('shows each node type one time, in the sequence of the categories', () => {
    const groups = paletteGroups('', true, true);
    expect(groups.map((g) => g.category)).toEqual([...nodeCategories]);
    expect(typesOf('').sort()).toEqual(Object.keys(nodeCatalog).sort());
    expect(groups.find((g) => g.category === 'Logic')!.types).toEqual(['router', 'foreach', 'loop', 'subworkflow']);
  });

  it('finds a node by its name, its description or a related word', () => {
    expect(typesOf('http')).toEqual(['http']);
    expect(typesOf('  LOOP ')).toEqual(['foreach', 'loop']);
    expect(typesOf('human')).toEqual(['approval']);
    expect(typesOf('model route')).toEqual(['model_router']);
    expect(typesOf('logic')).toEqual(['router', 'foreach', 'loop', 'subworkflow']);
    expect(paletteGroups('no such node', true)).toEqual([]);
  });

  it('shows the code node only when the installation has the code runner', () => {
    expect(typesOf('python')).toEqual(['code']);
    expect(typesOf('python', true, false)).toEqual([]);
    expect(typesOf('', true, false)).not.toContain('code');
  });

  it('hides the HTTP request node when connectors are off', () => {
    expect(typesOf('', false)).not.toContain('http');
    expect(typesOf('rest', false)).toEqual([]);
  });
});

describe('duplicateNodes', () => {
  const nodes = toFlowNodes(graph);
  const edges = toFlowEdges(graph);
  const pick = (...ids: string[]) => nodes.filter((n) => ids.includes(n.id));

  it('copies nodes with new ids, an offset and the connections between them', () => {
    const copy = duplicateNodes(pick('gate', 'writer'), edges, nodes);
    expect(copy.skipped).toBe(0);
    expect(copy.nodes.map((n) => n.id)).toEqual(['approval_1', 'agent_1']);
    expect(copy.nodes.map((n) => n.data.node.name)).toEqual(['New approval copy', 'New agent copy']);
    expect(copy.nodes.every((n) => n.selected && n.position.x === 40 && n.position.y === 40)).toBe(true);
    const between = edges.filter((e) => ['gate', 'writer'].includes(e.source) && ['gate', 'writer'].includes(e.target));
    expect(copy.edges).toHaveLength(between.length);
    for (const edge of copy.edges) {
      expect(['approval_1', 'agent_1']).toContain(edge.source);
      expect(['approval_1', 'agent_1']).toContain(edge.target);
      expect(edges.map((e) => e.id)).not.toContain(edge.id);
    }
    const all = toGraph([...nodes, ...copy.nodes], [...edges, ...copy.edges], {});
    expect(new Set(all.nodes.map((n) => n.id)).size).toBe(all.nodes.length);
    expect(new Set(all.edges.map((e) => e.id)).size).toBe(all.edges.length);
  });

  it('does not copy the start node when the workflow has one', () => {
    const copy = duplicateNodes(pick('start', 'done'), edges, nodes);
    expect(copy.skipped).toBe(1);
    expect(copy.nodes.map((n) => n.data.node.type)).toEqual(['output']);
    expect(copy.edges).toEqual([]);
  });

  it('gives each copy of the same node a different id and keeps one "copy" in the name', () => {
    const first = duplicateNodes(pick('writer'), edges, nodes);
    const second = duplicateNodes(first.nodes, [], [...nodes, ...first.nodes]);
    expect(second.nodes[0]!.id).toBe('agent_2');
    expect(second.nodes[0]!.data.node.name).toBe('New agent copy');
    expect(duplicateNodes(pick('note_1'), edges, nodes).nodes[0]!.data.node.name).toBe('Note');
  });
});

describe('code nodes', () => {
  const code = defaultNode('code', 'code_1', at, tools) as NodeOf<'code'>;
  const nodes = (node: NodeOf<'code'>) => toFlowNodes({ state: {}, nodes: [defaultNode('trigger', 'start', at, tools), node, defaultNode('output', 'done', at, tools)], edges: [] });
  const links = [
    { id: 'e0', source: 'start', target: 'code_1', data: {} },
    { id: 'e1', source: 'code_1', target: 'done', data: {} },
  ];

  it('starts with a Python function and has an error output', () => {
    expect(code.config.code).toContain('def main(ctx):');
    expect(sourceHandles(code).map((h) => h.id)).toEqual([null, 'error']);
    expect(graphProblems(toGraph(nodes(code), links, {}))).toEqual([]);
  });

  it('reports empty code and a package with a space', () => {
    expect(graphProblems(toGraph(nodes({ ...code, config: { ...code.config, code: '' } }), links, {}))).toEqual(['Run code (config.code): A code node needs code.']);
    expect(graphProblems(toGraph(nodes({ ...code, config: { ...code.config, packages: ['langchain; rm -rf /'] } }), links, {}))).toEqual([
      'Run code (config.packages): A package has a name and an optional version rule, without spaces.',
    ]);
  });

  it('can be a tool for agents, with no connections', () => {
    const tool: NodeOf<'code'> = {
      ...code,
      config: { ...code.config, tool: { name: 'word_count', description: 'Count the words.', parameters: { type: 'object', properties: {} } } },
    };
    const withTool: WorkflowGraph = { ...graph, nodes: [...graph.nodes, tool] };
    expect(graphProblems(withTool)).toEqual([]);
    expect(codeTools(withTool.nodes)).toEqual([{ name: 'word_count', description: 'Count the words.' }]);
    expect(sourceHandles(tool)).toEqual([]);
    expect(hasTarget(tool)).toBe(false);
    expect(hasTarget(code)).toBe(true);
    const nodes = toFlowNodes(withTool);
    expect(connectionProblem({ source: 'start', target: tool.id, sourceHandle: null }, nodes, [])).toMatch(/tool for agents/);
    expect(graphProblems({ ...withTool, edges: [...withTool.edges, { id: 'x', source: 'start', target: tool.id }] })).toEqual([
      'The node "Run code" is a tool for agents. A tool cannot have connections.',
    ]);
    expect(graphProblems({ ...withTool, nodes: [...withTool.nodes, { ...tool, id: 'code_2' }] })).toEqual(['Two code nodes are tools with the same name.']);
    expect(graphProblems({ ...graph, nodes: [...graph.nodes, { ...tool, config: { ...tool.config, tool: { ...tool.config.tool!, name: 'Bad Name' } } }] })[0]).toMatch(/small letters/);
  });
});
