import type { NodeType, WorkflowEdge, WorkflowGraph, WorkflowNode } from './workflow';

export class GraphError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GraphError';
  }
}

export function isLoopEdge(edge: WorkflowEdge): boolean {
  return edge.loop === true;
}

export function isErrorEdge(edge: Pick<WorkflowEdge, 'when'>): boolean {
  return edge.when === 'error';
}

const failable: NodeType[] = ['agent', 'tool', 'http', 'model_router', 'subworkflow', 'code'];

export function canFail(type: NodeType): boolean {
  return failable.includes(type);
}

export function isLoopType(type: NodeType | undefined): boolean {
  return type === 'foreach' || type === 'loop';
}

export function isCodeTool(node: WorkflowNode): boolean {
  return node.type === 'code' && node.config.tool !== undefined;
}

export function isFlowNode(node: WorkflowNode): boolean {
  return node.type !== 'note' && !isCodeTool(node);
}

export function validateGraph(graph: WorkflowGraph): string[] {
  const nodes = graph.nodes.filter(isFlowNode);
  const tools = graph.nodes.filter(isCodeTool);
  const toolNames = tools.map((n) => (n.type === 'code' ? n.config.tool?.name : undefined));
  if (new Set(toolNames).size !== toolNames.length) throw new GraphError('Two code nodes are tools with the same name.');
  for (const e of graph.edges) {
    const tool = tools.find((n) => n.id === e.source || n.id === e.target);
    if (tool) throw new GraphError(`The node "${tool.name}" is a tool for agents. A tool cannot have connections.`);
  }
  const ids = new Set(nodes.map((n) => n.id));
  const typeOf = new Map(nodes.map((n) => [n.id, n.type]));
  if (ids.size !== nodes.length) throw new GraphError('Two nodes share an id.');
  const entries = nodes.filter((n) => n.type === 'trigger' || n.type === 'schedule');
  if (entries.length !== 1) throw new GraphError('The workflow needs exactly one trigger or schedule node.');

  for (const e of graph.edges) {
    if (!ids.has(e.source) || !ids.has(e.target)) throw new GraphError(`Edge ${e.id} points at a missing node.`);
    if (e.target === entries[0]!.id) throw new GraphError(`Edge ${e.id} points into the ${entries[0]!.type} node.`);
    if (isErrorEdge(e)) {
      if (!canFail(typeOf.get(e.source)!)) throw new GraphError(`Edge ${e.id} is an error branch, but its source node has no error output.`);
      if (isLoopEdge(e)) throw new GraphError(`Edge ${e.id} is an error branch. An error branch cannot be a loop edge.`);
    }
  }

  const forward = graph.edges.filter((e) => !isLoopEdge(e));
  const indegree = new Map([...ids].map((id) => [id, 0]));
  for (const e of forward) indegree.set(e.target, (indegree.get(e.target) ?? 0) + 1);
  const queue = [...ids].filter((id) => indegree.get(id) === 0);
  if (queue.length === 0) throw new GraphError('The workflow has no starting node.');
  const order: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const e of forward) {
      if (e.source !== id) continue;
      const left = (indegree.get(e.target) ?? 0) - 1;
      indegree.set(e.target, left);
      if (left === 0) queue.push(e.target);
    }
  }
  if (order.length !== ids.size) {
    throw new GraphError('The workflow has a cycle. Use a for-each node, a loop node or the rejected output of an approval node to go back.');
  }

  const reaches = (from: string, to: string): boolean => {
    const seen = new Set<string>();
    const stack = forward.filter((e) => e.source === from).map((e) => e.target);
    while (stack.length) {
      const id = stack.pop()!;
      if (id === to) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const e of forward) if (e.source === id) stack.push(e.target);
    }
    return false;
  };

  const nameOf = new Map(nodes.map((n) => [n.id, n.name]));
  const loopEdges = graph.edges.filter(isLoopEdge);

  for (const loop of nodes) {
    if (!isLoopType(loop.type)) continue;
    const out = forward.filter((e) => e.source === loop.id);
    for (const e of out) {
      if (e.route !== 'each' && e.route !== 'done') {
        throw new GraphError(`Edge ${e.id} must start at the each output or the done output of "${loop.name}".`);
      }
    }
    const first = out.filter((e) => e.route === 'each').map((e) => e.target);
    if (first.length === 0) throw new GraphError(`"${loop.name}" needs a connection from its each output to the first node of its body.`);
    const body = new Set<string>();
    const stack = [...first];
    while (stack.length) {
      const id = stack.pop()!;
      if (body.has(id)) continue;
      body.add(id);
      for (const e of forward) if (e.source === id) stack.push(e.target);
    }
    for (const id of body) {
      if (typeOf.get(id) === 'approval') throw new GraphError(`The approval node "${nameOf.get(id)}" cannot be in the body of "${loop.name}".`);
    }
    const back = loopEdges.filter((e) => e.target === loop.id && typeOf.get(e.source) !== 'approval');
    if (back.length !== 1) throw new GraphError(`"${loop.name}" needs one loop edge from the last node of its body back to "${loop.name}".`);
    if (!body.has(back[0]!.source)) throw new GraphError(`Loop edge ${back[0]!.id} must start at a node in the body of "${loop.name}".`);
    for (const e of forward) {
      if (!body.has(e.target)) continue;
      if (e.source === loop.id && e.route === 'done') {
        throw new GraphError(`The done output of "${loop.name}" connects to "${nameOf.get(e.target)}", but that node is in the body of "${loop.name}".`);
      }
      if (e.source !== loop.id && !body.has(e.source)) {
        throw new GraphError(`Edge ${e.id} goes into the body of "${loop.name}" from outside. Connect it to "${loop.name}" instead.`);
      }
    }
  }

  for (const e of loopEdges) {
    if (isLoopType(typeOf.get(e.target)) && typeOf.get(e.source) !== 'approval') continue;
    if (typeOf.get(e.source) !== 'approval') throw new GraphError(`Loop edge ${e.id} must start at an approval node.`);
    if (e.when !== 'rejected') throw new GraphError(`Loop edge ${e.id} must be on the rejected branch.`);
    if (e.target === e.source || !reaches(e.target, e.source)) {
      throw new GraphError(`Loop edge ${e.id} must point back to a node before the approval.`);
    }
  }

  return order;
}
