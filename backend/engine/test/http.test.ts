import { describe, expect, it } from 'vitest';
import { HTTP_TOOL, RetryableError, workflowGraph, type ChaosSettings, type ModelProvider, type RunEvent, type StreamEvent } from '@switchyard/shared';
import { builtinTools, createSimulatedProvider, createToolRegistry, executeRun, resolveBody, type ToolDef } from '../src';

const noChaos: ChaosSettings = { failureRate: 0, malformedRate: 0, latencyMs: [0, 0] };
const instant = async () => {};

function httpTool(seen: Record<string, unknown>[]): ToolDef {
  return {
    name: HTTP_TOOL,
    description: 'A stub for the HTTP request host tool.',
    async run(args) {
      seen.push(args);
      if (String(args.url).includes('/busy')) throw new RetryableError('HTTP 503 from api.example.com', 'http_status');
      return { status: 200, headers: {}, body: { id: 7 } };
    },
  };
}

const graphWith = (config: Record<string, unknown>) =>
  workflowGraph.parse({
    nodes: [
      { id: 'start', name: 'Start', position: { x: 0, y: 0 }, type: 'trigger', config: {} },
      { id: 'call', name: 'Call the API', position: { x: 200, y: 0 }, type: 'http', config },
      { id: 'done', name: 'Done', position: { x: 400, y: 0 }, type: 'output', config: { template: '{{ nodes.call.output.body.id }}' } },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 'call' },
      { id: 'e2', source: 'call', target: 'done' },
    ],
  });

async function run(config: Record<string, unknown>, input: Record<string, unknown> = { text: 'hello' }) {
  const seen: Record<string, unknown>[] = [];
  const events: RunEvent[] = [];
  const result = await executeRun({
    graph: graphWith(config),
    input,
    seed: 1,
    chaos: noChaos,
    providerFor: () => createSimulatedProvider({ chaos: noChaos, sleep: instant }),
    tools: createToolRegistry([...builtinTools, httpTool(seen)]),
    onEvent: (e) => void events.push(e),
    sleep: instant,
    now: () => 0,
  });
  return { result, seen, events };
}

describe('the HTTP request node', () => {
  it('sends the resolved request to the host tool and keeps the reply as its output', async () => {
    const { result, seen } = await run(
      {
        method: 'POST',
        url: 'https://api.example.com/tickets/{{ $input.id }}',
        headers: { 'X-Source': '{{ $input.source }}' },
        body: '{"text":"{{ $input.text }}","count":2}',
        connectionId: 'abc',
        writeState: { status: '{{ output.status }}' },
      },
      { text: 'She said "hi"', id: 9, source: 'email' },
    );
    expect(result.status).toBe('succeeded');
    expect(result.output).toBe(7);
    expect(result.snapshot.state.status).toBe(200);
    expect(seen).toEqual([
      {
        method: 'POST',
        url: 'https://api.example.com/tickets/9',
        headers: { 'X-Source': 'email' },
        timeoutMs: 20_000,
        body: { text: 'She said "hi"', count: 2 },
        connectionId: 'abc',
      },
    ]);
  });

  it('tries a retryable failure again and then fails the node', async () => {
    const { result, seen, events } = await run({ url: 'https://api.example.com/busy', retries: 1 });
    expect(result.status).toBe('failed');
    expect(result.error).toBe('Call the API: HTTP 503 from api.example.com');
    expect(seen).toHaveLength(2);
    expect(events.filter((e) => e.type === 'node.retrying')).toHaveLength(1);
  });
});

describe('request bodies', () => {
  const scope = { $input: { text: 'a "b"', n: 3 }, $state: {}, $vars: {}, nodes: {} };

  it('has no body for an empty template', () => {
    expect(resolveBody('  ', scope)).toBeUndefined();
    expect(resolveBody('{{ $input.nope }}', scope)).toBeUndefined();
  });

  it('puts each template of a JSON body in as a JSON value', () => {
    expect(resolveBody('{"t":"{{ $input.text }}","n":"{{ $input.n }}","list":["x {{ $input.n }}"]}', scope)).toEqual({ t: 'a "b"', n: 3, list: ['x 3'] });
  });

  it('keeps a text body as text and a whole reference as its value', () => {
    expect(resolveBody('note: {{ $input.text }}', scope)).toBe('note: a "b"');
    expect(resolveBody('{{ $input }}', scope)).toEqual({ text: 'a "b"', n: 3 });
  });
});

describe('agent tool calls', () => {
  const rogue: ModelProvider = {
    id: 'rogue',
    async *generate(): AsyncGenerator<StreamEvent> {
      yield { type: 'tool_call', call: { id: 'c1', name: 'deploys.recent', args: {} } };
      yield { type: 'usage', inputTokens: 1, outputTokens: 1 };
    },
  };

  it('refuses a tool that the agent does not have', async () => {
    const graph = workflowGraph.parse({
      nodes: [
        { id: 'start', name: 'Start', position: { x: 0, y: 0 }, type: 'trigger', config: {} },
        { id: 'agent', name: 'Agent', position: { x: 200, y: 0 }, type: 'agent', config: { tools: ['kb.search', HTTP_TOOL], retries: 0 } },
      ],
      edges: [{ id: 'e1', source: 'start', target: 'agent' }],
    });
    const events: RunEvent[] = [];
    const result = await executeRun({
      graph,
      input: { text: 'x' },
      seed: 1,
      chaos: noChaos,
      providerFor: () => rogue,
      tools: createToolRegistry(builtinTools),
      onEvent: (e) => void events.push(e),
      sleep: instant,
      now: () => 0,
    });
    expect(result.status).toBe('failed');
    expect(result.error).toContain('this agent does not have that tool');
    expect(events.some((e) => e.type === 'node.tool_call')).toBe(false);
  });
});
