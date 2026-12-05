import {
  GraphError,
  HTTP_TOOL,
  RetryableError,
  isLoopEdge,
  validateGraph,
  type ChaosSettings,
  type ChatMessage,
  type ModelProvider,
  type NodeOf,
  type NodeStatus,
  type RunEvent,
  type RunEventBody,
  type RunStatus,
  type WorkflowEdge,
  type WorkflowGraph,
  type WorkflowNode,
} from '@switchyard/shared';
import { between, deriveSeed, mulberry32 } from './rng';
import { checkSchema, schemaInstruction, stripCodeFence } from './schema-check';
import { resolveBody, resolveString, resolveTemplate, type TemplateScope } from './template';
import type { ToolRegistry } from './tools';

export { GraphError, validateGraph };

export type NodeRecord = {
  status: NodeStatus;
  output?: unknown;
  attempts: number;
  error?: string;
};

export type RunSnapshot = {
  nodes: Record<string, NodeRecord>;
  edges: Record<string, 'taken' | 'skipped'>;
  state: Record<string, unknown>;
  tokens: { input: number; output: number };
  steps: number;
  revisions: Record<string, number>;
};

export type ApprovalDecision = { decision: 'approved' | 'rejected'; comment?: string; by?: string; iteration?: number };

export type ExecuteOptions = {
  graph: WorkflowGraph;
  input: Record<string, unknown>;
  vars?: Record<string, unknown>;
  snapshot?: RunSnapshot;
  approvals?: Record<string, ApprovalDecision>;
  seed: number;
  chaos: ChaosSettings;
  providerFor: (model: string) => ModelProvider;
  tools: ToolRegistry;
  onEvent: (event: RunEvent) => void | Promise<void>;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  limits?: { maxSteps?: number; maxTokens?: number };
  signal?: AbortSignal;
  tenantId?: string;
};

export type RunResult = {
  status: Extract<RunStatus, 'succeeded' | 'failed' | 'waiting' | 'cancelled'>;
  snapshot: RunSnapshot;
  output?: unknown;
  error?: string;
  tokens: number;
  costUsd: number;
};

const PRICE = { input: 3 / 1_000_000, output: 15 / 1_000_000 };

class BudgetError extends Error {}

type NodeOutcome =
  | { kind: 'done'; output: unknown; taken: (edge: WorkflowEdge) => boolean }
  | { kind: 'waiting'; message: string };

export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason ?? new Error('aborted'));
      },
      { once: true },
    );
  });
}

export function rustOnlyFeature(graph: WorkflowGraph): string | undefined {
  for (const node of graph.nodes) {
    if (node.type === 'router' && node.config.routes.some((r) => (r.conditions?.length ?? 0) > 0)) return 'a router with conditions';
    if (node.type === 'model_router') return 'a model router node';
    if (node.type === 'foreach') return 'a for-each node';
    if (node.type === 'loop') return 'a loop node';
    if (node.type === 'subworkflow') return 'a sub-workflow node';
    if (node.type === 'code') return 'a code node';
  }
  if (graph.edges.some((e) => e.when === 'error')) return 'an error branch';
  return undefined;
}

export async function executeRun(opts: ExecuteOptions): Promise<RunResult> {
  const rustOnly = rustOnlyFeature(opts.graph);
  if (rustOnly) throw new GraphError(`The TypeScript engine cannot run ${rustOnly}. The Rust engine runs it.`);
  const sleep = opts.sleep ?? defaultSleep;
  const started = (opts.now ?? Date.now)();
  const now = () => (opts.now ?? Date.now)() - started;
  const maxSteps = opts.limits?.maxSteps ?? 50;
  const maxTokens = opts.limits?.maxTokens ?? 200_000;
  const resumed = Boolean(opts.snapshot);

  const order = validateGraph(opts.graph);
  const nodes = new Map(opts.graph.nodes.filter((n) => n.type !== 'note').map((n) => [n.id, n]));
  const incoming = new Map<string, WorkflowEdge[]>();
  const outgoing = new Map<string, WorkflowEdge[]>();
  for (const id of nodes.keys()) {
    incoming.set(id, []);
    outgoing.set(id, []);
  }
  const forwardEdges = opts.graph.edges.filter((e) => !isLoopEdge(e));
  for (const e of forwardEdges) {
    incoming.get(e.target)!.push(e);
    outgoing.get(e.source)!.push(e);
  }

  const loopBack = new Map<string, { targetId: string; maxRevisions: number }>();
  for (const e of opts.graph.edges) {
    if (!isLoopEdge(e)) continue;
    const approval = nodes.get(e.source);
    const maxRevisions = approval?.type === 'approval' ? approval.config.maxRevisions : 0;
    loopBack.set(e.source, { targetId: e.target, maxRevisions });
  }

  const loopBody = (approvalId: string, targetId: string): Set<string> => {
    const down = new Set<string>();
    const stack = [targetId];
    while (stack.length) {
      const id = stack.pop()!;
      if (down.has(id)) continue;
      down.add(id);
      for (const e of outgoing.get(id) ?? []) stack.push(e.target);
    }
    const body = new Set<string>();
    const up = [approvalId];
    while (up.length) {
      const id = up.pop()!;
      if (body.has(id) || !down.has(id)) continue;
      body.add(id);
      for (const e of incoming.get(id) ?? []) up.push(e.source);
    }
    return body;
  };

  const snap: RunSnapshot = structuredClone(
    opts.snapshot ?? {
      nodes: {},
      edges: {},
      state: structuredClone(opts.graph.state ?? {}),
      tokens: { input: 0, output: 0 },
      steps: 0,
      revisions: {},
    },
  );
  snap.revisions ??= {};
  for (const id of nodes.keys()) {
    const rec = snap.nodes[id];
    if (!rec || rec.status === 'running' || rec.status === 'waiting') {
      snap.nodes[id] = { status: 'pending', attempts: rec?.attempts ?? 0 };
    }
  }

  const emit = async (body: RunEventBody) => {
    await opts.onEvent({ ...body, t: now() } as RunEvent);
  };

  const scope = (): TemplateScope => ({
    $input: opts.input,
    $state: snap.state,
    $vars: opts.vars ?? {},
    nodes: Object.fromEntries(Object.entries(snap.nodes).map(([id, r]) => [id, { output: r.output }])),
  });

  const cost = () => snap.tokens.input * PRICE.input + snap.tokens.output * PRICE.output;
  const totalTokens = () => snap.tokens.input + snap.tokens.output;

  const writeState = async (writes: Record<string, string>, output: unknown) => {
    for (const [key, tpl] of Object.entries(writes)) {
      const value = resolveTemplate(tpl, { ...scope(), output });
      snap.state[key] = value;
      await emit({ type: 'state.updated', key, value });
    }
  };

  const callTool = async (nodeId: string, name: string, args: Record<string, unknown>, seed: number) => {
    const tool = opts.tools.get(name);
    if (!tool) throw new Error(`Unknown tool "${name}".`);
    await emit({ type: 'node.tool_call', nodeId, tool: name, args });
    const t0 = now();
    const rng = mulberry32(seed);
    await sleep(between(rng, opts.chaos.latencyMs[0] / 2, opts.chaos.latencyMs[1] / 2), opts.signal);
    if (rng() < opts.chaos.failureRate) {
      await emit({ type: 'node.tool_result', nodeId, tool: name, ok: false, ms: now() - t0 });
      throw new RetryableError(`${name} returned 429 (simulated)`, 'rate_limited');
    }
    let result: unknown;
    try {
      result = await tool.run(args, { tenantId: opts.tenantId, signal: opts.signal });
    } catch (err) {
      await emit({ type: 'node.tool_result', nodeId, tool: name, ok: false, ms: now() - t0 });
      throw err;
    }
    await emit({ type: 'node.tool_result', nodeId, tool: name, ok: true, ms: now() - t0 });
    return result;
  };

  const runAgent = async (node: NodeOf<'agent'>, attempt: number, signal: AbortSignal): Promise<NodeOutcome> => {
    const { config } = node;
    const chain = [{ model: config.model, modelName: config.modelName }, ...(config.fallbacks ?? [])];
    let active = 0;
    const messages: ChatMessage[] = [{ role: 'user', content: resolveString(config.prompt, scope()) }];
    const allowed = config.tools.filter((name) => name !== HTTP_TOOL);
    const tools = opts.tools.specs(allowed);
    const revision = Object.values(snap.revisions).reduce((sum, n) => sum + n, 0);
    const outputSchema = config.outputSchema && Object.keys(config.outputSchema).length > 0 ? config.outputSchema : undefined;
    let text = '';
    for (let turn = 0; turn < (config.maxTurns ?? 4); turn++) {
      const calls: { id: string; name: string; args: Record<string, unknown> }[] = [];
      for (;;) {
        const choice = chain[active]!;
        calls.length = 0;
        text = '';
        try {
          for await (const ev of opts.providerFor(choice.model).generate({
            persona: config.persona,
            system: [resolveString(config.instructions, scope()), outputSchema ? schemaInstruction(outputSchema) : '']
              .filter(Boolean)
              .join('\n\n'),
            messages,
            tools,
            model: choice.modelName || undefined,
            temperature: config.temperature,
            maxOutputTokens: config.maxOutputTokens,
            outputSchema,
            seed: deriveSeed(opts.seed, node.id, attempt, turn, ...(revision > 0 ? [revision] : []), ...(active > 0 ? ['fallback', active] : [])),
            signal,
          })) {
            if (ev.type === 'text') {
              text += ev.text;
              await emit({ type: 'node.token', nodeId: node.id, text: ev.text });
            } else if (ev.type === 'tool_call') {
              calls.push(ev.call);
            } else if (ev.type === 'usage') {
              snap.tokens.input += ev.inputTokens;
              snap.tokens.output += ev.outputTokens;
              if (totalTokens() > maxTokens) throw new BudgetError(`Token budget of ${maxTokens} exceeded.`);
            }
          }
          break;
        } catch (err) {
          if (err instanceof BudgetError || signal.aborted || active + 1 >= chain.length) throw err;
          active++;
          await emit({ type: 'node.fallback', nodeId: node.id, index: active, error: err instanceof Error ? err.message : String(err) });
        }
      }
      if (calls.length === 0) break;
      messages.push({ role: 'assistant', content: text, toolCalls: calls });
      for (const [i, call] of calls.entries()) {
        if (!allowed.includes(call.name)) throw new Error(`The model called "${call.name}", but this agent does not have that tool.`);
        const result = await callTool(node.id, call.name, call.args, deriveSeed(opts.seed, node.id, attempt, turn, 'tool', i));
        messages.push({ role: 'tool', toolCallId: call.id, content: JSON.stringify(result) });
      }
    }

    let output: unknown = { text };
    if (outputSchema) {
      try {
        output = JSON.parse(stripCodeFence(text));
      } catch {
        throw new RetryableError('Model returned malformed JSON', 'malformed_output');
      }
      const problem = checkSchema(output, outputSchema);
      if (problem) throw new RetryableError(`The output does not match the schema at ${problem}`, 'schema_mismatch');
    } else if (text.trim().startsWith('{')) {
      try {
        output = JSON.parse(text);
      } catch {
        throw new RetryableError('Model returned malformed JSON', 'malformed_output');
      }
    }
    await writeState(config.writeState, output);
    return { kind: 'done', output, taken: () => true };
  };

  const runNode = async (node: WorkflowNode, attempt: number, signal: AbortSignal): Promise<NodeOutcome> => {
    switch (node.type) {
      case 'trigger':
      case 'schedule':
        return { kind: 'done', output: opts.input, taken: () => true };
      case 'agent':
        return runAgent(node, attempt, signal);
      case 'tool': {
        const args = Object.fromEntries(
          Object.entries(node.config.args).map(([k, tpl]) => [k, resolveTemplate(tpl, scope())]),
        );
        const output = await callTool(node.id, node.config.tool, args, deriveSeed(opts.seed, node.id, attempt));
        await writeState(node.config.writeState, output);
        return { kind: 'done', output, taken: () => true };
      }
      case 'http': {
        const s = scope();
        const { config } = node;
        const body = resolveBody(config.body, s);
        const args: Record<string, unknown> = {
          method: config.method,
          url: resolveString(config.url, s),
          headers: Object.fromEntries(Object.entries(config.headers).map(([k, tpl]) => [k, resolveString(tpl, s)])),
          timeoutMs: config.timeoutMs,
        };
        if (body !== undefined) args.body = body;
        if (config.connectionId) args.connectionId = config.connectionId;
        const output = await callTool(node.id, HTTP_TOOL, args, deriveSeed(opts.seed, node.id, attempt));
        await writeState(config.writeState, output);
        return { kind: 'done', output, taken: () => true };
      }
      case 'router': {
        const value = resolveString(node.config.value, scope());
        const route = node.config.routes.find((r) => r.equals === value)?.route ?? node.config.defaultRoute;
        return { kind: 'done', output: { value, route }, taken: (e) => e.route === undefined || e.route === route };
      }
      case 'model_router':
      case 'foreach':
      case 'loop':
      case 'subworkflow':
      case 'code':
        throw new GraphError(`The TypeScript engine cannot run a ${node.type} node. The Rust engine runs it.`);
      case 'approval': {
        const decision = opts.approvals?.[node.id];
        const current = snap.revisions[node.id] ?? 0;
        if (!decision || (decision.iteration ?? 0) !== current) return { kind: 'waiting', message: node.config.message };
        return {
          kind: 'done',
          output: decision,
          taken: (e) => (e.when ?? 'approved') === decision.decision,
        };
      }
      case 'output':
        return { kind: 'done', output: resolveTemplate(node.config.template, scope()), taken: () => true };
      case 'note':
        return { kind: 'done', output: null, taken: () => false };
    }
  };

  const policy = (node: WorkflowNode) =>
    node.type === 'agent' || node.type === 'tool' || node.type === 'http'
      ? { retries: node.config.retries, timeoutMs: node.config.timeoutMs }
      : { retries: 0, timeoutMs: 60_000 };

  const execute = async (node: WorkflowNode): Promise<NodeOutcome> => {
    const { retries, timeoutMs } = policy(node);
    const rec = snap.nodes[node.id]!;
    for (let attempt = 1; ; attempt++) {
      snap.steps++;
      if (snap.steps > maxSteps) throw new BudgetError(`Step budget of ${maxSteps} exceeded.`);
      rec.attempts = attempt;
      await emit({ type: 'node.started', nodeId: node.id, attempt });
      const controller = new AbortController();
      const onAbort = () => controller.abort(opts.signal?.reason);
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(
        () => controller.abort(new RetryableError(`Timed out after ${timeoutMs} ms`, 'timeout')),
        timeoutMs,
      );
      try {
        return await Promise.race([
          runNode(node, attempt, controller.signal),
          new Promise<never>((_, reject) =>
            controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true }),
          ),
        ]);
      } catch (err) {
        if (opts.signal?.aborted) throw err;
        const retryable = err instanceof RetryableError;
        if (!retryable || attempt > retries) throw err;
        const delayMs = 250 * 2 ** (attempt - 1) + between(mulberry32(deriveSeed(opts.seed, node.id, attempt, 'jitter')), 0, 100);
        await emit({ type: 'node.retrying', nodeId: node.id, attempt, error: err.message, delayMs });
        await sleep(delayMs, opts.signal);
      } finally {
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onAbort);
      }
    }
  };

  await emit({ type: 'run.started', resumed });

  const running = new Map<string, Promise<void>>();
  let failure: string | undefined;
  let waiting = false;
  const started_ = new Map<string, number>();

  const resolveOutgoing = (id: string, taken: (e: WorkflowEdge) => boolean) => {
    for (const e of outgoing.get(id) ?? []) snap.edges[e.id] = taken(e) ? 'taken' : 'skipped';
  };

  const readyNodes = () =>
    order.filter((id) => {
      if (snap.nodes[id]!.status !== 'pending' || running.has(id)) return false;
      return (incoming.get(id) ?? []).every((e) => snap.edges[e.id] !== undefined);
    });

  for (;;) {
    if (!failure && !opts.signal?.aborted) {
      let progressed = true;
      while (progressed) {
        progressed = false;
        for (const id of readyNodes()) {
          const node = nodes.get(id)!;
          const edgesIn = incoming.get(id) ?? [];
          if (edgesIn.length > 0 && edgesIn.every((e) => snap.edges[e.id] === 'skipped')) {
            snap.nodes[id]!.status = 'skipped';
            resolveOutgoing(id, () => false);
            await emit({ type: 'node.skipped', nodeId: id, reason: 'No incoming path was taken.' });
            progressed = true;
            continue;
          }
          snap.nodes[id]!.status = 'running';
          started_.set(id, now());
          const task = execute(node)
            .then(async (outcome) => {
              const rec = snap.nodes[id]!;
              if (outcome.kind === 'waiting') {
                rec.status = 'waiting';
                waiting = true;
                await emit({ type: 'node.waiting', nodeId: id, message: outcome.message });
                return;
              }
              const back = loopBack.get(id);
              const decision = outcome.output as ApprovalDecision | undefined;
              if (node.type === 'approval' && back && decision?.decision === 'rejected' && (snap.revisions[id] ?? 0) < back.maxRevisions) {
                await emit({
                  type: 'node.completed',
                  nodeId: id,
                  output: outcome.output,
                  tokens: totalTokens(),
                  ms: now() - (started_.get(id) ?? 0),
                });
                snap.revisions[id] = (snap.revisions[id] ?? 0) + 1;
                const body = loopBody(id, back.targetId);
                for (const bid of body) snap.nodes[bid] = { status: 'pending', attempts: 0 };
                for (const e of forwardEdges) if (body.has(e.source) && body.has(e.target)) delete snap.edges[e.id];
                await emit({ type: 'loop.revise', approvalId: id, targetId: back.targetId, revision: snap.revisions[id] });
                return;
              }
              rec.status = 'done';
              rec.output = outcome.output;
              resolveOutgoing(id, outcome.taken);
              await emit({
                type: 'node.completed',
                nodeId: id,
                output: outcome.output,
                tokens: totalTokens(),
                ms: now() - (started_.get(id) ?? 0),
              });
            })
            .catch(async (err: unknown) => {
              const message = err instanceof Error ? err.message : String(err);
              snap.nodes[id]!.status = 'failed';
              snap.nodes[id]!.error = message;
              failure ??= `${node.name}: ${message}`;
              await emit({ type: 'node.failed', nodeId: id, error: message });
            })
            .finally(() => running.delete(id));
          running.set(id, task);
        }
      }
    }
    if (running.size === 0) break;
    await Promise.race(running.values());
  }

  const tokens = totalTokens();
  const costUsd = Number(cost().toFixed(6));

  if (opts.signal?.aborted) {
    await emit({ type: 'run.completed', status: 'cancelled', tokens, costUsd });
    return { status: 'cancelled', snapshot: snap, tokens, costUsd };
  }
  if (failure) {
    await emit({ type: 'run.completed', status: 'failed', error: failure, tokens, costUsd });
    return { status: 'failed', snapshot: snap, error: failure, tokens, costUsd };
  }
  if (waiting) {
    await emit({ type: 'run.completed', status: 'waiting', tokens, costUsd });
    return { status: 'waiting', snapshot: snap, tokens, costUsd };
  }
  const outputs = order.filter((id) => nodes.get(id)?.type === 'output' && snap.nodes[id]?.status === 'done');
  const last = outputs.at(-1);
  const output = last ? snap.nodes[last]?.output : undefined;
  await emit({ type: 'run.completed', status: 'succeeded', output, tokens, costUsd });
  return { status: 'succeeded', snapshot: snap, output, tokens, costUsd };
}

export function scheduleOf(graph: WorkflowGraph) {
  const node = graph.nodes.find((n) => n.type === 'schedule');
  return node?.type === 'schedule' ? node.config : null;
}
