import { describe, expect, it } from 'vitest';
import { workflowGraph, type ChaosSettings } from '@switchyard/shared';
import { builtinTools, createSimulatedProvider, createToolRegistry, executeRun, rustOnlyFeature, templates, validateGraph } from '../src';

const noChaos: ChaosSettings = { failureRate: 0, malformedRate: 0, latencyMs: [0, 0] };
const at = { x: 0, y: 0 };

const start = { id: 'start', name: 'Start', position: at, type: 'trigger', config: {} };
const done = { id: 'done', name: 'Done', position: at, type: 'output', config: {} };

function run(graph: ReturnType<typeof workflowGraph.parse>) {
  return executeRun({
    graph,
    input: { text: 'hello' },
    seed: 1,
    chaos: noChaos,
    providerFor: () => createSimulatedProvider({ chaos: noChaos, sleep: async () => {} }),
    tools: createToolRegistry(builtinTools),
    onEvent: () => {},
    sleep: async () => {},
  });
}

describe('features that only the Rust engine runs', () => {
  it('refuses a router that has conditions', async () => {
    const graph = workflowGraph.parse({
      nodes: [
        start,
        {
          id: 'pick',
          name: 'Pick',
          position: at,
          type: 'router',
          config: { value: '{{ $input.text }}', defaultRoute: 'other', routes: [{ route: 'a', equals: '', conditions: [{ op: 'contains', compare: 'x' }] }] },
        },
        done,
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'pick' },
        { id: 'e2', source: 'pick', target: 'done', route: 'other' },
      ],
    });
    expect(rustOnlyFeature(graph)).toBe('a router with conditions');
    await expect(run(graph)).rejects.toThrow('The TypeScript engine cannot run a router with conditions. The Rust engine runs it.');
  });

  it('refuses a model router node', async () => {
    const graph = workflowGraph.parse({
      nodes: [start, { id: 'pick', name: 'Pick', position: at, type: 'model_router', config: { routes: [{ route: 'a' }], defaultRoute: 'other' } }, done],
      edges: [
        { id: 'e1', source: 'start', target: 'pick' },
        { id: 'e2', source: 'pick', target: 'done', route: 'other' },
      ],
    });
    await expect(run(graph)).rejects.toThrow('The TypeScript engine cannot run a model router node. The Rust engine runs it.');
    expect(rustOnlyFeature(graph)).toBe('a model router node');
  });

  it('refuses a for-each node, a loop node, an error branch and a sub-workflow node', () => {
    const body = { id: 'work', name: 'Work', position: at, type: 'tool', config: { tool: 'kb.search' } };
    const loopEdges = [
      { id: 'e1', source: 'start', target: 'again' },
      { id: 'e2', source: 'again', target: 'work', route: 'each' },
      { id: 'e3', source: 'work', target: 'again', loop: true },
      { id: 'e4', source: 'again', target: 'done', route: 'done' },
    ];
    const foreach = workflowGraph.parse({ nodes: [start, { id: 'again', name: 'Again', position: at, type: 'foreach', config: {} }, body, done], edges: loopEdges });
    expect(rustOnlyFeature(foreach)).toBe('a for-each node');
    const loop = workflowGraph.parse({
      nodes: [start, { id: 'again', name: 'Again', position: at, type: 'loop', config: { until: [{ value: '{{ $state.ok }}', op: 'is_not_empty' }] } }, body, done],
      edges: loopEdges,
    });
    expect(rustOnlyFeature(loop)).toBe('a loop node');
    const errorBranch = workflowGraph.parse({
      nodes: [start, body, done],
      edges: [
        { id: 'e1', source: 'start', target: 'work' },
        { id: 'e2', source: 'work', target: 'done', when: 'error' },
      ],
    });
    expect(rustOnlyFeature(errorBranch)).toBe('an error branch');
    const subworkflow = workflowGraph.parse({
      nodes: [start, { id: 'work', name: 'Work', position: at, type: 'subworkflow', config: { workflowId: 'wf-1' } }, done],
      edges: [
        { id: 'e1', source: 'start', target: 'work' },
        { id: 'e2', source: 'work', target: 'done' },
      ],
    });
    expect(rustOnlyFeature(subworkflow)).toBe('a sub-workflow node');
    const code = workflowGraph.parse({
      nodes: [start, { id: 'work', name: 'Work', position: at, type: 'code', config: { code: 'def main(ctx):\n    return 1' } }, done],
      edges: [
        { id: 'e1', source: 'start', target: 'work' },
        { id: 'e2', source: 'work', target: 'done' },
      ],
    });
    expect(rustOnlyFeature(code)).toBe('a code node');
  });

  it('runs a router that has only exact values', async () => {
    const graph = workflowGraph.parse({
      nodes: [start, { id: 'pick', name: 'Pick', position: at, type: 'router', config: { value: '{{ $input.text }}', defaultRoute: 'other', routes: [{ route: 'a', equals: 'hello' }] } }, done],
      edges: [
        { id: 'e1', source: 'start', target: 'pick' },
        { id: 'e2', source: 'pick', target: 'done', route: 'a' },
      ],
    });
    expect(rustOnlyFeature(graph)).toBeUndefined();
    expect((await run(graph)).status).toBe('succeeded');
  });
});

describe('gallery templates', () => {
  it('has only templates with a correct graph', () => {
    for (const template of templates) {
      expect(() => validateGraph(workflowGraph.parse(template.graph)), template.slug).not.toThrow();
    }
  });

  it('has a template that uses the control-flow nodes of the Rust engine', () => {
    const batch = templates.find((t) => t.slug === 'ticket-batch-routing')!;
    expect(rustOnlyFeature(batch.graph)).toBe('a for-each node');
    expect(JSON.parse(batch.sampleInput.text)).toHaveLength(3);
  });
});
