import { z } from 'zod';

const position = z.object({ x: z.number(), y: z.number() });

const retryPolicy = z.object({
  retries: z.number().int().min(0).max(5).default(2),
  timeoutMs: z.number().int().min(100).max(120_000).default(20_000),
});

const stateWrites = z.record(z.string(), z.string()).default({});

export const triggerNode = z.object({
  type: z.literal('trigger'),
  config: z.object({
    kind: z.enum(['manual', 'webhook']).default('manual'),
  }),
});

export const scheduleNode = z.object({
  type: z.literal('schedule'),
  config: z.object({
    cron: z.string().trim().min(1, 'A schedule needs a cron expression.').max(200),
    timezone: z.string().trim().min(1).max(64).default('UTC'),
    input: z.object({ text: z.string().max(20_000) }).catchall(z.unknown()).default({ text: '' }),
  }),
});

export const agentNode = z.object({
  type: z.literal('agent'),
  config: retryPolicy.extend({
    persona: z.enum(['triage', 'researcher', 'writer', 'reviewer', 'generic']).default('generic'),
    instructions: z.string().default(''),
    prompt: z.string().default('{{ $input.text }}'),
    tools: z.array(z.string()).default([]),
    model: z.string().default('simulated'),
    modelName: z.string().trim().max(200).optional(),
    temperature: z.number().min(0).max(2).optional(),
    maxOutputTokens: z.number().int().min(1).max(64_000).optional(),
    maxTurns: z.number().int().min(1).max(25).optional(),
    outputSchema: z.record(z.string(), z.unknown()).optional(),
    fallbacks: z
      .array(z.object({ model: z.string().min(1), modelName: z.string().trim().max(200).optional() }))
      .max(3)
      .optional(),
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

export const HTTP_TOOL = 'http.request';

export const httpNode = z.object({
  type: z.literal('http'),
  config: retryPolicy.extend({
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'),
    url: z.string().trim().min(1, 'An HTTP request needs a URL.').max(2000),
    headers: z.record(z.string(), z.string()).default({}),
    body: z.string().max(100_000).default(''),
    connectionId: z.string().max(64).optional(),
    writeState: stateWrites,
  }),
});

export const conditionOps = [
  'equals',
  'not_equals',
  'contains',
  'not_contains',
  'starts_with',
  'ends_with',
  'matches',
  'gt',
  'gte',
  'lt',
  'lte',
  'is_empty',
  'is_not_empty',
] as const;
export type ConditionOp = (typeof conditionOps)[number];

export const condition = z.object({
  value: z.string().max(2000).optional(),
  op: z.enum(conditionOps),
  compare: z.string().max(2000).optional(),
  ignoreCase: z.boolean().optional(),
});
export type Condition = z.infer<typeof condition>;

export const routerNode = z.object({
  type: z.literal('router'),
  config: z.object({
    value: z.string(),
    routes: z
      .array(
        z.object({
          route: z.string(),
          equals: z.string(),
          match: z.enum(['all', 'any']).optional(),
          conditions: z.array(condition).max(10).optional(),
        }),
      )
      .min(1),
    defaultRoute: z.string(),
  }),
});

export const modelRouterNode = z.object({
  type: z.literal('model_router'),
  config: retryPolicy.extend({
    model: z.string().default('simulated'),
    modelName: z.string().trim().max(200).optional(),
    instructions: z.string().max(10_000).default(''),
    input: z.string().max(20_000).default('{{ $input.text }}'),
    routes: z
      .array(z.object({ route: z.string().trim().min(1, 'A route needs a name.').max(60), description: z.string().max(500).default('') }))
      .min(1)
      .max(20),
    defaultRoute: z.string().trim().min(1, 'The model router needs a default route.').max(60),
    writeState: stateWrites,
  }),
});

export const foreachNode = z.object({
  type: z.literal('foreach'),
  config: z.object({
    items: z.string().trim().min(1, 'A for-each node needs a list.').max(2000).default('{{ $input.items }}'),
    maxItems: z.number().int().min(1).max(200).default(50),
  }),
});

export const loopNode = z.object({
  type: z.literal('loop'),
  config: z.object({
    match: z.enum(['all', 'any']).default('all'),
    until: z.array(condition).min(1, 'A loop node needs a condition.').max(10),
    maxIterations: z.number().int().min(1).max(50).default(5),
  }),
});

export const subworkflowNode = z.object({
  type: z.literal('subworkflow'),
  config: z.object({
    workflowId: z.string().trim().min(1, 'Select a workflow.').max(80),
    input: z.string().max(20_000).default('{{ $input }}'),
    items: z.string().trim().max(2000).optional(),
    maxItems: z.number().int().min(1).max(200).default(50),
    concurrency: z.number().int().min(1).max(8).default(1),
    writeState: stateWrites,
  }),
});

const packageSpec = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[@A-Za-z0-9][A-Za-z0-9._/@[\],=<>~!^*+-]*$/, 'A package has a name and an optional version rule, without spaces.');

export const codeLanguages = ['python', 'javascript', 'typescript'] as const;

export const defaultCode: Record<(typeof codeLanguages)[number], string> = {
  python: 'def main(ctx):\n    text = ctx["input"].get("text", "")\n    return {"text": text.upper()}\n',
  javascript: 'export async function main(ctx) {\n  const text = String(ctx.input.text ?? "");\n  return { text: text.toUpperCase() };\n}\n',
  typescript:
    'type Context = {\n  input: Record<string, unknown>;\n  state: Record<string, unknown>;\n  vars: Record<string, unknown>;\n  nodes: Record<string, { output: unknown }>;\n  stream(text: string): void;\n  usage(use: { inputTokens?: number; outputTokens?: number }): void;\n};\n\nexport async function main(ctx: Context) {\n  const text = String(ctx.input.text ?? "");\n  return { text: text.toUpperCase() };\n}\n',
};

const reservedSecretName = /^(PATH|HOME|TMPDIR|LANG|LD_PRELOAD|LD_LIBRARY_PATH|PYTHON.*|NODE_.*)$/;

export const codeSecret = z.object({
  name: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]{0,63}$/, 'The name of a secret has capital letters, digits and underscores, and starts with a letter.')
    .refine((name) => !reservedSecretName.test(name), 'The sandbox keeps this name for its own use.'),
  kind: z.enum(['connection', 'model']),
  id: z.string().min(1, 'Select a connection or a model key.').max(64),
});

export const codeTool = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]{0,47}$/, 'The name of a tool has small letters, digits and underscores, and starts with a letter.'),
  description: z.string().min(1, 'A tool needs a description. The model reads it.').max(500),
  parameters: z.record(z.string(), z.unknown()).default({ type: 'object', properties: {} }),
});

export const codeNode = z.object({
  type: z.literal('code'),
  config: z.object({
    language: z.enum(codeLanguages).default('python'),
    code: z.string().min(1, 'A code node needs code.').max(50_000),
    packages: z.array(packageSpec).max(20).default([]),
    secrets: z
      .array(codeSecret)
      .max(10)
      .default([])
      .refine((list) => new Set(list.map((item) => item.name)).size === list.length, 'Each secret needs a different name.'),
    tool: codeTool.optional(),
    retries: z.number().int().min(0).max(5).default(0),
    timeoutMs: z.number().int().min(1000).max(300_000).default(60_000),
    memoryMb: z.number().int().min(128).max(4096).default(512),
    writeState: stateWrites,
  }),
});

export const approvalNode = z.object({
  type: z.literal('approval'),
  config: z.object({
    message: z.string().default('Review before continuing'),
    role: z.enum(['owner', 'editor', 'approver']).default('approver'),
    maxRevisions: z.number().int().min(0).max(10).default(1),
  }),
});

export const outputNode = z.object({
  type: z.literal('output'),
  config: z.object({
    template: z.string().default('{{ $state }}'),
  }),
});

export const noteNode = z.object({
  type: z.literal('note'),
  config: z.object({ text: z.string().default('') }),
});

const nodeBody = z.discriminatedUnion('type', [
  triggerNode,
  scheduleNode,
  agentNode,
  toolNode,
  httpNode,
  routerNode,
  modelRouterNode,
  foreachNode,
  loopNode,
  subworkflowNode,
  codeNode,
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
  route: z.string().optional(),
  when: z.enum(['approved', 'rejected', 'error']).optional(),
  loop: z.boolean().optional(),
});

export const workflowGraph = z.object({
  nodes: z.array(workflowNode).min(1),
  edges: z.array(workflowEdge),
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
