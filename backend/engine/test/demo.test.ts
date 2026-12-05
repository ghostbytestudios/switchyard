import { describe, expect, it } from 'vitest';
import { demoOnlyProblems, SAMPLE_TOOLS, simulatedModelUse, type WorkflowGraph, type WorkflowNode } from '@switchyard/shared';
import { builtinTools, templates } from '../src/index';

const position = { x: 0, y: 0 };

const agent = (model: string, fallbacks?: { model: string }[], tools: string[] = []): WorkflowNode => ({
  id: 'writer',
  name: 'Writer',
  type: 'agent',
  position,
  config: { persona: 'generic', instructions: '', prompt: '{{ $input.text }}', tools, model, fallbacks, retries: 2, timeoutMs: 20_000, writeState: {} },
});

const graph = (...nodes: WorkflowNode[]): Pick<WorkflowGraph, 'nodes'> => ({ nodes });

describe('demo-only parts of a graph', () => {
  it('names each built-in tool of the engine as a sample tool', () => {
    expect(builtinTools.map((t) => t.name)).toEqual([...SAMPLE_TOOLS]);
  });

  it('finds the simulated model on an agent, on a fallback and on a model router', () => {
    expect(simulatedModelUse(agent('simulated'))).toBe('model');
    expect(simulatedModelUse(agent('key-1', [{ model: 'simulated' }]))).toBe('fallback');
    expect(simulatedModelUse(agent('key-1', [{ model: 'key-2' }]))).toBeNull();
    const router: WorkflowNode = {
      id: 'pick',
      name: 'Pick',
      type: 'model_router',
      position,
      config: { model: 'simulated', instructions: '', input: '{{ $input.text }}', routes: [{ route: 'a', description: '' }], defaultRoute: 'a', retries: 2, timeoutMs: 20_000, writeState: {} },
    };
    expect(simulatedModelUse(router)).toBe('model');
  });

  it('gives one problem for each node that cannot run in a user workspace', () => {
    const tool: WorkflowNode = { id: 'search', name: 'Search', type: 'tool', position, config: { tool: 'kb.search', args: {}, retries: 2, timeoutMs: 10_000, writeState: {} } };
    expect(demoOnlyProblems(graph(agent('simulated'), tool))).toEqual([
      'The node "Writer" has no model. Select a model in the node settings.',
      'The node "Search" uses the tool kb.search, which is not in this workspace. Select a different tool.',
    ]);
    expect(demoOnlyProblems(graph(agent('key-1', undefined, ['crm.lookup_customer', 'tickets.create'])))).toHaveLength(1);
    expect(demoOnlyProblems(graph(agent('key-1', [{ model: 'key-2' }], ['tickets.create'])))).toEqual([]);
  });

  it('finds a demo-only part in each template', () => {
    for (const template of templates) expect(demoOnlyProblems(template.graph).length).toBeGreaterThan(0);
  });
});
