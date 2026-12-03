import { describe, expect, it } from 'vitest';
import type { ChaosSettings, RunEvent, WorkflowGraph } from '@switchyard/shared';
import {
  builtinTools,
  createSimulatedProvider,
  createToolRegistry,
  executeRun,
  GraphError,
  incidentSummary,
  resolveTemplate,
  scheduleOf,
  supportTriage,
  validateGraph,
  type ExecuteOptions,
} from '../src';

const noChaos: ChaosSettings = { failureRate: 0, malformedRate: 0, latencyMs: [0, 0] };
const instant = async () => {};

function setup(overrides: Partial<ExecuteOptions> = {}) {
  const events: RunEvent[] = [];
  const chaos = overrides.chaos ?? noChaos;
  const opts: ExecuteOptions = {
    graph: supportTriage.graph,
    input: supportTriage.sampleInput,
    seed: 4812,
    chaos,
    providerFor: () => createSimulatedProvider({ chaos, sleep: instant }),
    tools: createToolRegistry(builtinTools),
    onEvent: (e) => void events.push(e),
    sleep: instant,
    now: () => 0,
    ...overrides,
  };
  return { opts, events };
}

const types = (events: RunEvent[], nodeId: string) =>
  events.filter((e) => 'nodeId' in e && e.nodeId === nodeId).map((e) => e.type);

describe('support ticket triage', () => {
  it('routes a billing ticket, skips the other branch and pauses for approval', async () => {
    const { opts, events } = setup();
    const result = await executeRun(opts);

    expect(result.status).toBe('waiting');
    expect(result.snapshot.state.category).toBe('billing');
    expect(types(events, 'crm_lookup')).toContain('node.completed');
    expect(types(events, 'kb_search')).toEqual(['node.skipped']);
    expect(String(result.snapshot.state.draft)).toContain('INV-2291');
    expect(result.snapshot.nodes.approve?.status).toBe('waiting');
    expect(result.snapshot.nodes.send?.status).toBe('pending');
  });

  it('resumes from the snapshot once approved and returns the draft', async () => {
    const first = await executeRun(setup().opts);
    const { opts, events } = setup({ snapshot: first.snapshot, approvals: { approve: { decision: 'approved' } } });
    const result = await executeRun(opts);

    expect(result.status).toBe('succeeded');
    expect(result.output).toBe(first.snapshot.state.draft);
    expect(types(events, 'triage')).toEqual([]);
    expect(types(events, 'send')).toContain('node.completed');
  });

  it('sends the draft back for a revision when the reply is rejected', async () => {
    const first = await executeRun(setup().opts);
    const { opts, events } = setup({
      snapshot: first.snapshot,
      approvals: { approve: { decision: 'rejected', comment: 'Too vague', iteration: 0 } },
    });
    const result = await executeRun(opts);

    expect(result.status).toBe('waiting');
    expect(result.snapshot.revisions.approve).toBe(1);
    expect(types(events, 'writer')).toContain('node.completed');
    expect(events.some((e) => e.type === 'loop.revise')).toBe(true);
    expect(result.snapshot.nodes.approve?.status).toBe('waiting');
    expect(result.snapshot.nodes.send?.status).toBe('pending');
  });

  it('approves a revised draft and sends it', async () => {
    const first = await executeRun(setup().opts);
    const second = await executeRun(
      setup({ snapshot: first.snapshot, approvals: { approve: { decision: 'rejected', iteration: 0 } } }).opts,
    );
    const revisedDraft = String(second.snapshot.state.draft);
    const { opts } = setup({ snapshot: second.snapshot, approvals: { approve: { decision: 'approved', iteration: 1 } } });
    const result = await executeRun(opts);

    expect(result.status).toBe('succeeded');
    expect(result.output).toBe(revisedDraft);
    expect(revisedDraft).not.toBe(String(first.snapshot.state.draft));
  });

  it('skips the send step after the revision cap runs out', async () => {
    let result = await executeRun(setup().opts);
    for (const iteration of [0, 1, 2]) {
      result = await executeRun(
        setup({ snapshot: result.snapshot, approvals: { approve: { decision: 'rejected', iteration } } }).opts,
      );
    }
    expect(result.snapshot.revisions.approve).toBe(2);
    expect(result.status).toBe('succeeded');
    expect(result.snapshot.nodes.send?.status).toBe('skipped');
  });

  it('routes a technical ticket to the knowledge base', async () => {
    const { opts } = setup({ input: { text: 'The API returns a 502 error when I log in.' } });
    const result = await executeRun(opts);
    expect(result.snapshot.state.category).toBe('technical');
    expect(result.snapshot.nodes.kb_search?.status).toBe('done');
    expect(result.snapshot.nodes.crm_lookup?.status).toBe('skipped');
  });
});

describe('determinism and chaos', () => {
  const chaos: ChaosSettings = { failureRate: 0.35, malformedRate: 0.3, latencyMs: [0, 0] };

  it('produces identical events for the same seed', async () => {
    const a = setup({ chaos });
    const b = setup({ chaos });
    await executeRun(a.opts);
    await executeRun(b.opts);
    expect(a.events).toEqual(b.events);
  });

  it('recovers from injected failures with retries', async () => {
    let retried = 0;
    let succeeded = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const { opts, events } = setup({ chaos, seed });
      const result = await executeRun(opts);
      retried += events.filter((e) => e.type === 'node.retrying').length;
      if (result.status === 'waiting') succeeded++;
    }
    expect(retried).toBeGreaterThan(0);
    expect(succeeded).toBeGreaterThan(10);
  });

  it('fails the run when retries run out', async () => {
    const harsh: ChaosSettings = { failureRate: 0.9, malformedRate: 0, latencyMs: [0, 0] };
    const { opts, events } = setup({ chaos: harsh });
    const result = await executeRun(opts);
    expect(result.status).toBe('failed');
    expect(events.at(-1)).toMatchObject({ type: 'run.completed', status: 'failed' });
  });

  it('stops at the step budget', async () => {
    const { opts } = setup({ limits: { maxSteps: 3 } });
    const result = await executeRun(opts);
    expect(result.status).toBe('failed');
    expect(result.error).toMatch(/Step budget/);
  });
});

describe('parallel branches', () => {
  it('runs both branches and joins them', async () => {
    const { opts, events } = setup({ graph: incidentSummary.graph, input: incidentSummary.sampleInput });
    const result = await executeRun(opts);
    expect(result.status).toBe('succeeded');
    expect(types(events, 'research')).toContain('node.tool_call');
    expect(String(result.output)).toContain('dep-881');
  });
});

describe('graph validation', () => {
  it('rejects cycles', async () => {
    const graph: WorkflowGraph = {
      state: {},
      nodes: [
        { id: 'a', name: 'A', type: 'trigger', position: { x: 0, y: 0 }, config: { kind: 'manual' } },
        { id: 'b', name: 'B', type: 'output', position: { x: 0, y: 0 }, config: { template: '' } },
        { id: 'c', name: 'C', type: 'output', position: { x: 0, y: 0 }, config: { template: '' } },
      ],
      edges: [
        { id: '1', source: 'a', target: 'b' },
        { id: '2', source: 'b', target: 'c' },
        { id: '3', source: 'c', target: 'b' },
      ],
    };
    await expect(executeRun(setup({ graph }).opts)).rejects.toBeInstanceOf(GraphError);
  });
});

describe('templates', () => {
  const scope = { $input: { text: 'hi' }, $state: { n: 2 }, $vars: { co: 'Acme' }, nodes: { x: { output: { a: [1] } } } };

  it('returns raw values for a whole reference', () => {
    expect(resolveTemplate('{{ nodes.x.output }}', scope)).toEqual({ a: [1] });
  });

  it('interpolates mixed strings', () => {
    expect(resolveTemplate('{{ $vars.co }} says {{ $input.text }} {{ $state.n }} {{ nodes.missing.output }}!', scope)).toBe(
      'Acme says hi 2 !',
    );
  });
});

describe('entry nodes', () => {
  const output = { id: 'out', name: 'Out', type: 'output', position: { x: 0, y: 0 }, config: { template: '{{ $input.text }}' } } as const;
  const schedule = {
    id: 'tick',
    name: 'Every minute',
    type: 'schedule',
    position: { x: 0, y: 0 },
    config: { cron: '* * * * *', timezone: 'UTC', input: { text: 'tick' } },
  } as const;
  const trigger = { id: 'go', name: 'Go', type: 'trigger', position: { x: 0, y: 0 }, config: { kind: 'manual' } } as const;

  it('starts a run from a schedule node', async () => {
    const graph: WorkflowGraph = { state: {}, nodes: [schedule, output], edges: [{ id: '1', source: 'tick', target: 'out' }] };
    const { opts, events } = setup({ graph, input: { text: 'tick' } });
    const result = await executeRun(opts);
    expect(result.status).toBe('succeeded');
    expect(result.output).toBe('tick');
    expect(types(events, 'tick')).toContain('node.completed');
  });

  it('needs exactly one trigger or schedule node', () => {
    const none: WorkflowGraph = { state: {}, nodes: [output], edges: [] };
    const two: WorkflowGraph = {
      state: {},
      nodes: [schedule, trigger, output],
      edges: [
        { id: '1', source: 'tick', target: 'out' },
        { id: '2', source: 'go', target: 'out' },
      ],
    };
    expect(() => validateGraph(none)).toThrow(GraphError);
    expect(() => validateGraph(two)).toThrow(/exactly one trigger or schedule/);
  });

  it('rejects an edge into the entry node', () => {
    const graph: WorkflowGraph = { state: {}, nodes: [schedule, output], edges: [{ id: '1', source: 'out', target: 'tick' }] };
    expect(() => validateGraph(graph)).toThrow(/points into the schedule node/);
  });

  it('reads the schedule from a graph', () => {
    expect(scheduleOf({ state: {}, nodes: [schedule, output], edges: [] })).toMatchObject({ cron: '* * * * *' });
    expect(scheduleOf({ state: {}, nodes: [trigger, output], edges: [] })).toBeNull();
  });
});

describe('loop edges', () => {
  const trigger = { id: 'go', name: 'Go', type: 'trigger', position: { x: 0, y: 0 }, config: { kind: 'manual' } } as const;
  const writer = {
    id: 'writer',
    name: 'Writer',
    type: 'agent',
    position: { x: 0, y: 0 },
    config: { persona: 'writer', instructions: '', prompt: '', tools: [], model: 'simulated', retries: 0, timeoutMs: 1000, writeState: {} },
  } as const;
  const approve = {
    id: 'approve',
    name: 'Approve',
    type: 'approval',
    position: { x: 0, y: 0 },
    config: { message: 'ok?', role: 'approver', maxRevisions: 1 },
  } as const;
  const out = { id: 'out', name: 'Out', type: 'output', position: { x: 0, y: 0 }, config: { template: '{{ $state }}' } } as const;
  const base = (edges: WorkflowGraph['edges']): WorkflowGraph => ({
    state: {},
    nodes: [trigger, writer, approve, out] as unknown as WorkflowGraph['nodes'],
    edges,
  });

  const forward = [
    { id: 'e1', source: 'go', target: 'writer' },
    { id: 'e2', source: 'writer', target: 'approve' },
    { id: 'e3', source: 'approve', target: 'out', when: 'approved' as const },
  ];

  it('accepts a loop edge from an approval back to an earlier node', () => {
    const order = validateGraph(base([...forward, { id: 'loop', source: 'approve', target: 'writer', when: 'rejected', loop: true }]));
    expect(order).toContain('writer');
  });

  it('rejects a loop edge that does not start at an approval node', () => {
    expect(() =>
      validateGraph(base([...forward, { id: 'loop', source: 'out', target: 'writer', when: 'rejected', loop: true }])),
    ).toThrow(/must start at an approval node/);
  });

  it('rejects a loop edge that is not on the rejected branch', () => {
    expect(() =>
      validateGraph(base([...forward, { id: 'loop', source: 'approve', target: 'writer', when: 'approved', loop: true }])),
    ).toThrow(/rejected branch/);
  });

  it('rejects a loop edge that does not point back to an earlier node', () => {
    expect(() =>
      validateGraph(base([...forward, { id: 'loop', source: 'approve', target: 'out', when: 'rejected', loop: true }])),
    ).toThrow(/point back to a node before the approval/);
  });

  it('still rejects a forward cycle', () => {
    expect(() =>
      validateGraph(base([...forward, { id: 'bad', source: 'out', target: 'writer' }])),
    ).toThrow(/cycle/);
  });
});
