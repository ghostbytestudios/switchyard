import type { WorkflowEdge, WorkflowGraph } from './workflow';

export class GraphError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GraphError';
  }
}

export function isLoopEdge(edge: WorkflowEdge): boolean {
  return edge.loop === true;
}

export function validateGraph(graph: WorkflowGraph): string[] {
  const nodes = graph.nodes.filter((n) => n.type !== 'note');
  const ids = new Set(nodes.map((n) => n.id));
  const typeOf = new Map(nodes.map((n) => [n.id, n.type]));
  if (ids.size !== nodes.length) throw new GraphError('Two nodes share an id.');
  const entries = nodes.filter((n) => n.type === 'trigger' || n.type === 'schedule');
  if (entries.length !== 1) throw new GraphError('The workflow needs exactly one trigger or schedule node.');

  for (const e of graph.edges) {
    if (!ids.has(e.source) || !ids.has(e.target)) throw new GraphError(`Edge ${e.id} points at a missing node.`);
    if (e.target === entries[0]!.id) throw new GraphError(`Edge ${e.id} points into the ${entries[0]!.type} node.`);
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
  if (order.length !== ids.size) throw new GraphError('The workflow has a cycle. Use a loop edge from an approval node instead.');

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

  for (const e of graph.edges) {
    if (!isLoopEdge(e)) continue;
    if (typeOf.get(e.source) !== 'approval') throw new GraphError(`Loop edge ${e.id} must start at an approval node.`);
    if (e.when !== 'rejected') throw new GraphError(`Loop edge ${e.id} must be on the rejected branch.`);
    if (e.target === e.source || !reaches(e.target, e.source)) {
      throw new GraphError(`Loop edge ${e.id} must point back to a node before the approval.`);
    }
  }

  return order;
}
