import { describe, expect, it } from 'vitest';
import { workflowGraph, type ChaosSettings } from '@switchyard/shared';
import { builtinTools, createSimulatedProvider, createToolRegistry, executeRun, rustOnlyFeature } from '../src';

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
