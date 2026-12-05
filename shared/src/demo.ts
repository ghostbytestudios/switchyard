import type { WorkflowGraph, WorkflowNode } from './workflow';

export const SIMULATED_MODEL = 'simulated';

export const SAMPLE_TOOLS: readonly string[] = ['crm.lookup_customer', 'kb.search', 'deploys.recent'];

export function simulatedModelUse(node: WorkflowNode): 'model' | 'fallback' | null {
  if (node.type === 'agent') {
    if (node.config.model === SIMULATED_MODEL) return 'model';
    if ((node.config.fallbacks ?? []).some((f) => f.model === SIMULATED_MODEL)) return 'fallback';
  }
  if (node.type === 'model_router' && node.config.model === SIMULATED_MODEL) return 'model';
  return null;
}

export function toolsOf(node: WorkflowNode): string[] {
  if (node.type === 'agent') return node.config.tools;
  if (node.type === 'tool') return [node.config.tool];
  return [];
}

export function demoOnlyProblems(graph: Pick<WorkflowGraph, 'nodes'>): string[] {
  const problems: string[] = [];
  for (const node of graph.nodes) {
    const use = simulatedModelUse(node);
    if (use === 'model') problems.push(`The node "${node.name}" has no model. Select a model in the node settings.`);
    if (use === 'fallback') problems.push(`The node "${node.name}" has a fallback with no model. Select a model for the fallback or remove the fallback.`);
    for (const tool of toolsOf(node)) {
      if (SAMPLE_TOOLS.includes(tool)) problems.push(`The node "${node.name}" uses the tool ${tool}, which is not in this workspace. Select a different tool.`);
    }
  }
  return problems;
}
