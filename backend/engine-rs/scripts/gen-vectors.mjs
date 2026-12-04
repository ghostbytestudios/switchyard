import {
  builtinTools,
  createSimulatedProvider,
  createToolRegistry,
  executeRun,
  supportTriage,
  incidentSummary,
  dailyIncidentDigest,
} from '@switchyard/engine';
import { RetryableError, workflowGraph } from '@switchyard/shared';

const httpStub = {
  name: 'http.request',
  description: 'A stub for the HTTP request host tool.',
  async run(args) {
    const url = String(args.url ?? '');
    if (url.includes('/missing')) throw new Error('HTTP 404 from api.example.com');
    if (url.includes('/busy')) throw new RetryableError('HTTP 503 from api.example.com', 'http_status');
    return { status: 200, headers: { 'content-type': 'application/json' }, body: { echo: args } };
  },
};

const ticketStub = {
  name: 'tickets.create',
  description: 'Create a ticket.',
  parameters: { type: 'object', properties: { title: { type: 'string' } } },
  async run(args) {
    return { status: 201, body: { id: 'T-1', args } };
  },
};

const httpGraph = (config) => ({
  nodes: [
    { id: 'start', name: 'Start', position: { x: 0, y: 0 }, type: 'trigger', config: {} },
    { id: 'call', name: 'Call the API', position: { x: 200, y: 0 }, type: 'http', config },
    { id: 'done', name: 'Done', position: { x: 400, y: 0 }, type: 'output', config: { template: '{{ nodes.call.output.body }}' } },
  ],
  edges: [
    { id: 'e1', source: 'start', target: 'call' },
    { id: 'e2', source: 'call', target: 'done' },
  ],
});

const instant = async () => {};
const noChaos = { failureRate: 0, malformedRate: 0, latencyMs: [0, 0] };
const chaosy = { failureRate: 0.35, malformedRate: 0.3, latencyMs: [0, 0] };

async function runStep({ graph, input, seed, chaos, limits, snapshot, approvals }) {
  const events = [];
  const result = await executeRun({
    graph,
    input,
    seed,
    chaos,
    limits,
    snapshot,
    approvals,
    providerFor: () => createSimulatedProvider({ chaos, sleep: instant }),
    tools: createToolRegistry([...builtinTools, httpStub, ticketStub]),
    onEvent: (e) => void events.push(e),
    sleep: instant,
    now: () => 0,
  });
  return { events, result };
}

async function scenario({ name, graph, input, seed, chaos = noChaos, limits, steps, parallel = false }) {
  const parsed = workflowGraph.parse(graph);
  const out = { name, graph: parsed, input, seed, chaos, limits: limits ?? null, parallel, steps: [] };
  let snapshot;
  for (const step of steps) {
    const { events, result } = await runStep({
      graph: parsed,
      input,
      seed,
      chaos,
      limits,
      snapshot,
      approvals: step.approvals ?? undefined,
    });
    out.steps.push({
      approvals: step.approvals ?? null,
      expected: {
        status: result.status,
        output: result.output ?? null,
        error: result.error ?? null,
        tokens: result.tokens,
        costUsd: result.costUsd,
        snapshot: result.snapshot,
        events,
      },
    });
    snapshot = result.snapshot;
  }
  return out;
}

const scenarios = [];

scenarios.push(
  await scenario({
    name: 'support_triage_billing_waiting',
    graph: supportTriage.graph,
    input: supportTriage.sampleInput,
    seed: 4812,
    steps: [{}],
  }),
);

scenarios.push(
  await scenario({
    name: 'support_triage_resume_approved',
    graph: supportTriage.graph,
    input: supportTriage.sampleInput,
    seed: 4812,
    steps: [{}, { approvals: { approve: { decision: 'approved' } } }],
  }),
);

scenarios.push(
  await scenario({
    name: 'support_triage_reject_revise',
    graph: supportTriage.graph,
    input: supportTriage.sampleInput,
    seed: 4812,
    steps: [{}, { approvals: { approve: { decision: 'rejected', comment: 'Too vague', iteration: 0 } } }],
  }),
);

scenarios.push(
  await scenario({
    name: 'support_triage_revise_then_approve',
    graph: supportTriage.graph,
    input: supportTriage.sampleInput,
    seed: 4812,
    steps: [
      {},
      { approvals: { approve: { decision: 'rejected', iteration: 0 } } },
      { approvals: { approve: { decision: 'approved', iteration: 1 } } },
    ],
  }),
);

scenarios.push(
  await scenario({
    name: 'support_triage_revision_cap',
    graph: supportTriage.graph,
    input: supportTriage.sampleInput,
    seed: 4812,
    steps: [
      {},
      { approvals: { approve: { decision: 'rejected', iteration: 0 } } },
      { approvals: { approve: { decision: 'rejected', iteration: 1 } } },
      { approvals: { approve: { decision: 'rejected', iteration: 2 } } },
    ],
  }),
);

scenarios.push(
  await scenario({
    name: 'support_triage_technical',
    graph: supportTriage.graph,
    input: { text: 'The API returns a 502 error when I log in.' },
    seed: 4812,
    steps: [{}],
  }),
);

for (let seed = 1; seed <= 20; seed++) {
  scenarios.push(
    await scenario({
      name: `support_triage_chaos_seed_${seed}`,
      graph: supportTriage.graph,
      input: supportTriage.sampleInput,
      seed,
      chaos: chaosy,
      steps: [{}],
    }),
  );
}

scenarios.push(
  await scenario({
    name: 'support_triage_harsh_fail',
    graph: supportTriage.graph,
    input: supportTriage.sampleInput,
    seed: 4812,
    chaos: { failureRate: 0.9, malformedRate: 0, latencyMs: [0, 0] },
    steps: [{}],
  }),
);

scenarios.push(
  await scenario({
    name: 'support_triage_step_budget',
    graph: supportTriage.graph,
    input: supportTriage.sampleInput,
    seed: 4812,
    limits: { maxSteps: 3 },
    steps: [{}],
  }),
);

scenarios.push(
  await scenario({
    name: 'incident_summary',
    graph: incidentSummary.graph,
    input: incidentSummary.sampleInput,
    seed: 4812,
    parallel: true,
    steps: [{}],
  }),
);

const triageSchema = (required) => {
  const graph = structuredClone(supportTriage.graph);
  graph.nodes.find((n) => n.id === 'triage').config.outputSchema = {
    type: 'object',
    required,
    properties: { category: { type: 'string', enum: ['billing', 'technical', 'general'] }, urgency: { type: 'string' } },
  };
  return graph;
};

scenarios.push(
  await scenario({
    name: 'support_triage_output_schema_match',
    graph: triageSchema(['category', 'urgency']),
    input: supportTriage.sampleInput,
    seed: 4812,
    steps: [{}],
  }),
);

scenarios.push(
  await scenario({
    name: 'support_triage_output_schema_mismatch',
    graph: triageSchema(['category', 'owner']),
    input: supportTriage.sampleInput,
    seed: 4812,
    steps: [{}],
  }),
);

const triageFallback = structuredClone(supportTriage.graph);
for (const node of triageFallback.nodes) {
  if (node.type === 'agent') node.config.fallbacks = [{ model: 'simulated' }, { model: 'simulated' }];
}

for (let seed = 1; seed <= 8; seed++) {
  scenarios.push(
    await scenario({
      name: `support_triage_fallback_chaos_seed_${seed}`,
      graph: triageFallback,
      input: supportTriage.sampleInput,
      seed,
      chaos: { failureRate: 0.6, malformedRate: 0, latencyMs: [0, 0] },
      steps: [{}],
    }),
  );
}

const oneToolTurn = structuredClone(incidentSummary.graph);
for (const node of oneToolTurn.nodes) {
  if (node.type === 'agent' && node.config.tools.length > 0) node.config.maxTurns = 1;
}

scenarios.push(
  await scenario({
    name: 'incident_summary_one_tool_turn',
    graph: oneToolTurn,
    input: incidentSummary.sampleInput,
    seed: 4812,
    parallel: true,
    steps: [{}],
  }),
);

scenarios.push(
  await scenario({
    name: 'daily_incident_digest',
    graph: dailyIncidentDigest.graph,
    input: dailyIncidentDigest.sampleInput,
    seed: 7,
    parallel: true,
    steps: [{}],
  }),
);

const httpInput = { text: 'She said "hello"\nand left.', id: 42, source: 'email' };

scenarios.push(
  await scenario({
    name: 'http_request_json_body',
    graph: httpGraph({
      method: 'POST',
      url: 'https://api.example.com/tickets/{{ $input.id }}',
      headers: { 'X-Source': '{{ $input.source }}' },
      body: '{"text":"{{ $input.text }}","meta":{"n":1,"tags":["a","{{ $input.source }}"],"missing":"{{ $input.nope }}"},"all":"{{ $input }}","note":"From {{ $input.source }}"}',
      connectionId: 'c0ffee',
      writeState: { status: '{{ output.status }}' },
    }),
    input: httpInput,
    seed: 11,
    steps: [{}],
  }),
);

scenarios.push(
  await scenario({
    name: 'http_request_text_body',
    graph: httpGraph({ method: 'PUT', url: 'https://api.example.com/notes', body: 'plain {{ $input.text }}' }),
    input: httpInput,
    seed: 11,
    steps: [{}],
  }),
);

scenarios.push(
  await scenario({
    name: 'http_request_whole_reference_body',
    graph: httpGraph({ method: 'POST', url: 'https://api.example.com/echo', body: ' {{ $input }} ' }),
    input: httpInput,
    seed: 11,
    steps: [{}],
  }),
);

scenarios.push(
  await scenario({
    name: 'http_request_get',
    graph: httpGraph({ url: 'https://api.example.com/items?source={{ $input.source }}' }),
    input: httpInput,
    seed: 11,
    steps: [{}],
  }),
);

scenarios.push(
  await scenario({
    name: 'http_request_missing',
    graph: httpGraph({ url: 'https://api.example.com/missing' }),
    input: httpInput,
    seed: 11,
    steps: [{}],
  }),
);

scenarios.push(
  await scenario({
    name: 'http_request_busy_retries',
    graph: httpGraph({ url: 'https://api.example.com/busy', retries: 2 }),
    input: httpInput,
    seed: 11,
    steps: [{}],
  }),
);

scenarios.push(
  await scenario({
    name: 'http_request_chaos',
    graph: httpGraph({ url: 'https://api.example.com/items', retries: 3 }),
    input: httpInput,
    seed: 3,
    chaos: chaosy,
    steps: [{}],
  }),
);

scenarios.push(
  await scenario({
    name: 'hosted_custom_tool',
    graph: {
      nodes: [
        { id: 'start', name: 'Start', position: { x: 0, y: 0 }, type: 'trigger', config: {} },
        { id: 'helper', name: 'Helper', position: { x: 200, y: 0 }, type: 'agent', config: { tools: ['tickets.create', 'kb.search', 'http.request'] } },
        { id: 'file', name: 'File a ticket', position: { x: 400, y: 0 }, type: 'tool', config: { tool: 'tickets.create', args: { title: '{{ $input.text }}' } } },
        { id: 'done', name: 'Done', position: { x: 600, y: 0 }, type: 'output', config: { template: '{{ nodes.file.output.body }}' } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'helper' },
        { id: 'e2', source: 'helper', target: 'file' },
        { id: 'e3', source: 'file', target: 'done' },
      ],
    },
    input: { text: 'The export page shows an error.' },
    seed: 5,
    steps: [{}],
  }),
);

process.stdout.write(JSON.stringify({ scenarios }, null, 2) + '\n');
