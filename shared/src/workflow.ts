import { z } from 'zod';

/**
 * The workflow graph is the contract between the builder UI, the API and the
 * engine. It is stored as JSON in `workflow_versions.graph`.
 *
 * Any string field in a node config may contain template references, resolved
 * at run time (see backend/engine/src/template.ts):
 *   {{ $input.text }}            the run's input
 *   {{ $state.category }}        shared run state (Flowise-style "flow state")
 *   {{ $vars.company_name }}     workspace variables
 *   {{ nodes.triage.output }}    any earlier node's output
 */

const position = z.object({ x: z.number(), y: z.number() });

const retryPolicy = z.object({
  retries: z.number().int().min(0).max(5).default(2),
  timeoutMs: z.number().int().min(100).max(120_000).default(20_000),
});

/** Copy values from a node's output into run state, e.g. { category: "{{ output.category }}" }. */
const stateWrites = z.record(z.string(), z.string()).default({});

export const triggerNode = z.object({
  type: z.literal('trigger'),
  config: z.object({
    kind: z.enum(['manual', 'webhook', 'schedule']).default('manual'),
  }),
});

export const agentNode = z.object({
  type: z.literal('agent'),
  config: retryPolicy.extend({
    /** Simulated persona, or a hint for real models about the role. */
    persona: z.enum(['triage', 'researcher', 'writer', 'reviewer', 'generic']).default('generic'),
    instructions: z.string().default(''),
    prompt: z.string().default('{{ $input.text }}'),
    tools: z.array(z.string()).default([]),
    /** "simulated", or the id of a stored provider key (bring your own key). */
    model: z.string().default('simulated'),
    writeState: stateWrites,
  }),
});

export const toolNode = z.object({
  type: z.literal('tool'),
  config: retryPolicy.extend({
    tool: z.string(),
    args: z.record(z.string(), z.string()).default({}),
    writeState: stateWrites,
  }),
});

export const routerNode = z.object({
  type: z.literal('router'),
  config: z.object({
    /** Template that produces the value to route on, e.g. "{{ $state.category }}". */
    value: z.string(),
    routes: z.array(z.object({ route: z.string(), equals: z.string() })).min(1),
    defaultRoute: z.string(),
  }),
});

export const approvalNode = z.object({
  type: z.literal('approval'),
  config: z.object({
    message: z.string().default('Review before continuing'),
    /** Role that may decide. Checked by the API, not the engine. */
    role: z.enum(['owner', 'editor', 'approver']).default('approver'),
  }),
});

export const outputNode = z.object({
  type: z.literal('output'),
  config: z.object({
    template: z.string().default('{{ $state }}'),
  }),
});

/** Sticky note on the canvas. Never executed. */
export const noteNode = z.object({
  type: z.literal('note'),
  config: z.object({ text: z.string().default('') }),
});

const nodeBody = z.discriminatedUnion('type', [
  triggerNode,
  agentNode,
  toolNode,
  routerNode,
  approvalNode,
  outputNode,
  noteNode,
]);

export const workflowNode = z.intersection(
  z.object({
    id: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'lowercase id, letters, digits and _'),
    name: z.string().min(1).max(80),
    position,
  }),
  nodeBody,
);

export const workflowEdge = z.object({
  id: z.string(),
  source: z.string(),
  target: z.string(),
  /** Only for edges leaving a router: which route this edge belongs to. */
  route: z.string().optional(),
  /** Only for edges leaving an approval node. */
  when: z.enum(['approved', 'rejected']).optional(),
});

export const workflowGraph = z.object({
  nodes: z.array(workflowNode).min(1),
  edges: z.array(workflowEdge),
  /** Initial run state, like Flowise's Start node flow state. */
  state: z.record(z.string(), z.unknown()).default({}),
});

export type WorkflowNode = z.infer<typeof workflowNode>;
export type WorkflowEdge = z.infer<typeof workflowEdge>;
export type WorkflowGraph = z.infer<typeof workflowGraph>;
export type NodeType = WorkflowNode['type'];
export type NodeOf<T extends NodeType> = Extract<WorkflowNode, { type: T }>;

export const chaosSettings = z.object({
  failureRate: z.number().min(0).max(0.9).default(0),
  malformedRate: z.number().min(0).max(0.9).default(0),
  latencyMs: z.tuple([z.number().int().min(0), z.number().int().min(0)]).default([0, 0]),
});
export type ChaosSettings = z.infer<typeof chaosSettings>;

export const runRequest = z.object({
  input: z.object({ text: z.string().max(20_000) }).catchall(z.unknown()),
  seed: z.number().int().optional(),
  chaos: chaosSettings.optional(),
});
export type RunRequest = z.infer<typeof runRequest>;
