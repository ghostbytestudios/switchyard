import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import {
  addMember,
  ApiError,
  createApiKey,
  createFromTemplate,
  ctxFor,
  deleteConnection,
  deleteCustomTool,
  deleteMcpServer,
  getWorkflow,
  isEmailAllowed,
  listConnections,
  listMcpServers,
  listWorkspaceTools,
  listProviderKeys,
  listVariables,
  listWorkflows,
  provisionUser,
  refreshMcpServer,
  saveConnection,
  saveCustomTool,
  saveMcpServer,
  saveProviderKey,
  saveVersion,
  sessionFor,
  startRun,
  triggerWithApiKey,
  type Ctx,
} from '@switchyard/api';
import { supportTriage } from '@switchyard/engine';
import { workflowGraph, type WorkflowGraph } from '@switchyard/shared';
import { createDb, enqueueRun, RUN_EXECUTE, schema, withTenant } from '@switchyard/db';

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('backend against Postgres', () => {
  const { db, pool } = createDb(url);
  let acme: Ctx;
  let globex: Ctx;
  let approver: Ctx;
  let triageId: string;

  beforeAll(async () => {
    acme = ctxFor(db, await sessionFor(db, 'demo@switchyard.dev', 'acme'));
    globex = ctxFor(db, await sessionFor(db, 'demo@switchyard.dev', 'globex'));
    approver = ctxFor(db, await sessionFor(db, 'approver@switchyard.dev', 'acme'));
    const wfs = await listWorkflows(acme);
    triageId = wfs.find((w) => w.name === 'Support ticket triage')!.id;
  });

  afterAll(async () => {
    await pool.end();
  });

  const approvalGraph = workflowGraph.parse({
    state: {},
    nodes: [
      { type: 'trigger', id: 'start', name: 'Start', position: { x: 0, y: 0 }, config: { kind: 'webhook' } },
      { type: 'approval', id: 'check', name: 'Check the request', position: { x: 0, y: 120 }, config: { message: 'Is this request correct?', role: 'approver', maxRevisions: 0 } },
      { type: 'output', id: 'done', name: 'Done', position: { x: 0, y: 240 }, config: { template: 'Approved: {{ $input.text }}' } },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 'check' },
      { id: 'e2', source: 'check', target: 'done' },
    ],
  });

  const insertWorkflow = (ctx: Ctx, graph: WorkflowGraph) =>
    withTenant(db, ctx.tenantId, async (t) => {
      const [wf] = await t.insert(schema.workflows).values({ tenantId: ctx.tenantId, name: 'Test workflow', sampleInput: { text: '' } }).returning();
      await t.insert(schema.workflowVersions).values({ tenantId: ctx.tenantId, workflowId: wf!.id, version: 1, graph });
      return wf!;
    });

  const jobsFor = (ctx: Ctx, runId: string) =>
    withTenant(db, ctx.tenantId, (t) =>
      t.select().from(schema.jobs).where(eq(sql`${schema.jobs.payload}->>'runId'`, runId)),
    );

  describe('tenant isolation (row-level security)', () => {
    it('each workspace sees only its own workflows', async () => {
      const a = await listWorkflows(acme);
      const g = await listWorkflows(globex);
      expect(a.length).toBeGreaterThanOrEqual(2);
      expect(g.length).toBeGreaterThanOrEqual(1);
      expect(a.map((w) => w.id)).not.toEqual(expect.arrayContaining(g.map((w) => w.id)));
    });

    it("cannot open another workspace's workflow by id", async () => {
      await expect(getWorkflow(globex, triageId)).rejects.toMatchObject({ status: 404 });
    });

    it('sees nothing at all without a tenant set', async () => {
      const rows = await db.transaction(async (t) => {
        await t.execute(sql`set local role switchyard_app`);
        return t.select().from(schema.workflows);
      });
      expect(rows).toHaveLength(0);
    });

    it('cannot write a row into another tenant', async () => {
      await expect(
        withTenant(db, acme.tenantId, (t) =>
          t.insert(schema.variables).values({ tenantId: globex.tenantId, key: 'sneaky', value: 'x' }),
        ),
      ).rejects.toSatisfy((err: Error) => /row-level security/.test(String((err.cause as Error | undefined)?.message)));
    });
  });

  describe('roles', () => {
    it('an approver cannot start runs', async () => {
      await expect(startRun(approver, triageId, { input: { text: 'hi' } })).rejects.toBeInstanceOf(ApiError);
    });
  });

  describe('the queue', () => {
    it('writes a run.execute job in the same tenant transaction as the run', async () => {
      const run = await startRun(acme, triageId, { input: { text: 'Login is broken' } });
      const jobs = await jobsFor(acme, run.id);
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({ kind: RUN_EXECUTE, status: 'queued', payload: { runId: run.id } });
      expect(await jobsFor(globex, run.id)).toHaveLength(0);
    });

    it('refuses to enqueue a job for another tenant', async () => {
      await expect(
        withTenant(db, acme.tenantId, (t) => enqueueRun(t, { tenantId: globex.tenantId, runId: crypto.randomUUID() })),
      ).rejects.toSatisfy((err: Error) => /row-level security/.test(`${err.message} ${(err.cause as Error | undefined)?.message}`));
    });
  });

  describe('saving from the node editor', () => {
    it('saves an edited graph as the next version', async () => {
      const wf = await createFromTemplate(acme, 'support-ticket-triage');
      const { version } = await getWorkflow(acme, wf.id);
      const edited: WorkflowGraph = {
        ...version.graph,
        nodes: [
          ...version.graph.nodes.map((n) => (n.id === 'triage' ? { ...n, name: 'Classify', position: { x: 400, y: 110 } } : n)),
          { id: 'note_1', name: 'Note', type: 'note', position: { x: 600, y: 0 }, config: { text: 'Edited on the canvas' } },
        ],
      };
      const saved = await saveVersion(acme, wf.id, edited);
      expect(saved.version).toBe(2);
      const { version: latest } = await getWorkflow(acme, wf.id);
      expect(latest.graph.nodes.find((n) => n.id === 'triage')).toMatchObject({ name: 'Classify', position: { x: 400, y: 110 } });
      expect(latest.graph.nodes.some((n) => n.id === 'note_1')).toBe(true);
    });

    it('refuses a graph with a cycle and refuses saves from an approver', async () => {
      const { version } = await getWorkflow(acme, triageId);
      const cyclic: WorkflowGraph = { ...version.graph, edges: [...version.graph.edges, { id: 'back', source: 'writer', target: 'triage' }] };
      await expect(saveVersion(acme, triageId, cyclic)).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/cycle/) });
      await expect(saveVersion(approver, triageId, version.graph)).rejects.toMatchObject({ status: 403 });
    });

    it('saves a sub-workflow node only with a different workflow of the workspace', async () => {
      const wf = await createFromTemplate(acme, 'incident-summary');
      const { version } = await getWorkflow(acme, wf.id);
      const [foreign] = await listWorkflows(globex);
      const withCall = (workflowId: string): WorkflowGraph => ({
        ...version.graph,
        nodes: [
          ...version.graph.nodes,
          { id: 'sub_1', name: 'Run the triage', type: 'subworkflow', position: { x: 0, y: 400 }, config: { workflowId, input: '{{ $input }}', maxItems: 50, concurrency: 1, writeState: {} } },
        ],
      });
      expect((await saveVersion(acme, wf.id, withCall(triageId))).version).toBe(2);
      await expect(saveVersion(acme, wf.id, withCall(wf.id))).rejects.toMatchObject({ status: 400, message: 'The node "Run the triage" cannot run its own workflow.' });
      await expect(saveVersion(acme, wf.id, withCall(foreign!.id))).rejects.toMatchObject({ status: 400, message: 'The node "Run the triage" uses a workflow that does not exist.' });
    });
  });

  describe('workspace keys', () => {
    it('stores model keys sealed and shows only a masked form', async () => {
      const secret = 'sk-ant-api03-TESTTESTTESTTESTTEST9876';
      const saved = await saveProviderKey(acme, 'anthropic', 'Test key', secret);
      expect(saved.masked).toBe('sk-ant-…9876');
      const listed = await listProviderKeys(acme);
      expect(JSON.stringify(listed)).not.toContain('TESTTEST');
      const raw = await withTenant(db, acme.tenantId, (t) => t.select().from(schema.providerKeys));
      expect(JSON.stringify(raw)).not.toContain('TESTTEST');
    });

    it('stores a key for an OpenAI-compatible provider with its base URL', async () => {
      const saved = await saveProviderKey(acme, 'groq', 'Groq', 'gsk_TESTTESTTESTTESTTEST1234', { model: 'llama-3.3-70b-versatile' });
      const listed = await listProviderKeys(acme);
      expect(listed.find((k) => k.id === saved.id)).toMatchObject({
        provider: 'groq',
        model: 'llama-3.3-70b-versatile',
        baseUrl: 'https://api.groq.com/openai/v1',
      });
      await expect(saveProviderKey(acme, 'groq', 'No model', 'gsk_x')).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/model name/) });
      await expect(saveProviderKey(acme, 'custom', 'No URL', 'x', { model: 'm' })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/base URL/) });
      await expect(saveProviderKey(acme, 'nope', 'Unknown', 'x')).rejects.toMatchObject({ status: 400 });
    });

    it('starts a run from a webhook with a workspace API key', async () => {
      const email = `hook-${Date.now()}@example.com`;
      await provisionUser(db, { email, name: 'Hook Person' });
      const own = ctxFor(db, await sessionFor(db, email));
      const wf = await insertWorkflow(own, approvalGraph);
      const { key } = await createApiKey(own, 'test hook');
      const run = await triggerWithApiKey(db, key, wf.id, { input: { text: 'Login is broken' } });
      expect(run.id).toBeTruthy();
      expect(await jobsFor(own, run.id)).toHaveLength(1);
      await expect(triggerWithApiKey(db, key, triageId, { input: { text: 'x' } })).rejects.toMatchObject({ status: 404 });
      await expect(triggerWithApiKey(db, 'sy_wrong', wf.id, { input: { text: 'x' } })).rejects.toMatchObject({ status: 401 });
    });
  });

  describe('connections', () => {
    let own: Ctx;

    beforeAll(async () => {
      const email = `connections-${Date.now()}@example.com`;
      await provisionUser(db, { email, name: 'Connection Person' });
      own = ctxFor(db, await sessionFor(db, email));
    });

    it('stores the secret sealed, binds it to a host and shows only a masked form', async () => {
      const secret = 'tok_CONNECTIONSECRET0000001234';
      const saved = await saveConnection(own, { name: 'billing_api', kind: 'bearer', host: 'https://API.Example.com/v1/items', secret });
      expect(saved.masked).toBe('…1234');
      const listed = await listConnections(own);
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({ name: 'billing_api', kind: 'bearer', host: 'api.example.com', param: null });
      const raw = await withTenant(db, own.tenantId, (t) => t.select().from(schema.connections));
      expect(JSON.stringify(raw)).not.toContain('CONNECTIONSECRET');
      expect(await listConnections(acme)).toHaveLength(0);
      await deleteConnection(own, saved.id);
      expect(await listConnections(own)).toHaveLength(0);
    });

    it('refuses incorrect input and a second connection with the same name', async () => {
      const saved = await saveConnection(own, { name: 'crm', kind: 'header', host: 'crm.example.com:8443', param: 'X-API-Key', secret: 'short' });
      expect(saved.masked).toBe('…');
      await expect(saveConnection(own, { name: 'crm', kind: 'bearer', host: 'crm.example.com', secret: 'x' })).rejects.toMatchObject({ status: 409 });
      await expect(saveConnection(own, { name: 'Bad Name', kind: 'bearer', host: 'a.example.com', secret: 'x' })).rejects.toMatchObject({ status: 400 });
      await expect(saveConnection(own, { name: 'a', kind: 'header', host: 'a.example.com', secret: 'x' })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/header name/) });
      await expect(saveConnection(own, { name: 'b', kind: 'header', host: 'a.example.com', param: 'Host', secret: 'x' })).rejects.toMatchObject({ status: 400 });
      await expect(saveConnection(own, { name: 'c', kind: 'bearer', host: 'not a host', secret: 'x' })).rejects.toMatchObject({ status: 400 });
      await expect(saveConnection(own, { name: 'd', kind: 'oauth', host: 'a.example.com', secret: 'x' })).rejects.toMatchObject({ status: 400 });
      await deleteConnection(own, saved.id);
    });

    it('saves an HTTP request node only with a connection of the workspace', async () => {
      const connection = await saveConnection(own, { name: 'tickets', kind: 'bearer', host: 'api.example.com', secret: 'x' });
      const wf = await insertWorkflow(own, supportTriage.graph);
      const { version } = await getWorkflow(own, wf.id);
      const withRequest = (connectionId?: string): WorkflowGraph => ({
        ...version.graph,
        nodes: [
          ...version.graph.nodes,
          {
            id: 'http_1',
            name: 'Call the API',
            type: 'http',
            position: { x: 0, y: 400 },
            config: { method: 'GET', url: 'https://api.example.com/items', headers: {}, body: '', connectionId, retries: 2, timeoutMs: 20_000, writeState: {} },
          },
        ],
      });
      expect((await saveVersion(own, wf.id, withRequest(connection.id))).version).toBe(2);
      await expect(saveVersion(own, wf.id, withRequest('00000000-0000-4000-8000-000000000000'))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/connection that does not exist/) });
      const before = process.env.SWITCHYARD_DEMO_EXTERNAL;
      delete process.env.SWITCHYARD_DEMO_EXTERNAL;
      try {
        await expect(saveVersion(acme, triageId, withRequest())).rejects.toMatchObject({ status: 403 });
      } finally {
        if (before !== undefined) process.env.SWITCHYARD_DEMO_EXTERNAL = before;
      }
      await deleteConnection(own, connection.id);
    });

    it('saves a code node only when the installation has the code runner, and not in the demo workspace', async () => {
      const wf = await insertWorkflow(own, supportTriage.graph);
      const { version } = await getWorkflow(own, wf.id);
      const withCode: WorkflowGraph = {
        ...version.graph,
        nodes: [
          ...version.graph.nodes,
          {
            id: 'code_1',
            name: 'Run code',
            type: 'code',
            position: { x: 0, y: 400 },
            config: { language: 'python', code: 'def main(ctx):\n    return 1\n', packages: ['langchain'], secrets: [], retries: 0, timeoutMs: 60_000, memoryMb: 512, writeState: {} },
          },
        ],
      };
      const before = { demo: process.env.SWITCHYARD_DEMO_EXTERNAL, runner: process.env.CODE_RUNNER_URL };
      delete process.env.SWITCHYARD_DEMO_EXTERNAL;
      delete process.env.CODE_RUNNER_URL;
      try {
        await expect(saveVersion(own, wf.id, withCode)).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/self-hosted installation/) });
        process.env.CODE_RUNNER_URL = 'http://runner:8788';
        expect((await saveVersion(own, wf.id, withCode)).version).toBe(2);
        const crm = await saveConnection(own, { name: 'code_crm', kind: 'bearer', host: 'crm.example.com', secret: 'x' });
        const withSecrets = (secrets: unknown[]) => ({
          ...withCode,
          nodes: withCode.nodes.map((n) => (n.id === 'code_1' ? { ...n, config: { ...n.config, secrets } } : n)),
        });
        expect((await saveVersion(own, wf.id, withSecrets([{ name: 'CRM_TOKEN', kind: 'connection', id: crm.id }]))).version).toBe(3);
        await expect(saveVersion(own, wf.id, withSecrets([{ name: 'CRM_TOKEN', kind: 'connection', id: '00000000-0000-4000-8000-000000000000' }]))).rejects.toMatchObject({
          status: 400,
          message: expect.stringMatching(/connection that does not exist for the secret CRM_TOKEN/),
        });
        await expect(saveVersion(own, wf.id, withSecrets([{ name: 'LLM_KEY', kind: 'model', id: crm.id }]))).rejects.toMatchObject({
          status: 400,
          message: expect.stringMatching(/model key that does not exist/),
        });
        await expect(saveVersion(own, wf.id, withSecrets([{ name: 'PATH', kind: 'connection', id: crm.id }]))).rejects.toMatchObject({ status: 400 });
        await expect(
          saveVersion(own, wf.id, withSecrets([{ name: 'A', kind: 'connection', id: crm.id }, { name: 'A', kind: 'connection', id: crm.id }])),
        ).rejects.toMatchObject({ status: 400 });
        await expect(saveVersion(acme, triageId, withCode)).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/code nodes/) });
      } finally {
        if (before.demo !== undefined) process.env.SWITCHYARD_DEMO_EXTERNAL = before.demo;
        if (before.runner === undefined) delete process.env.CODE_RUNNER_URL;
        else process.env.CODE_RUNNER_URL = before.runner;
      }
    });

    it('saves a custom tool and lists it without the sample tools of the demo', async () => {
      const connection = await saveConnection(own, { name: 'desk', kind: 'bearer', host: 'desk.example.com', secret: 'x' });
      const input = {
        name: 'tickets.create',
        description: 'Create a ticket.',
        method: 'POST',
        url: 'https://desk.example.com/tickets',
        body: '{"title":"{{ args.title }}"}',
        connectionId: connection.id,
      };
      const saved = await saveCustomTool(own, input);
      const again = await saveCustomTool(own, { ...input, description: 'Create a support ticket.' });
      expect(again.id).toBe(saved.id);
      const tools = await listWorkspaceTools(own);
      expect(tools.find((t) => t.name === 'tickets.create')).toMatchObject({ description: 'Create a support ticket.', source: 'custom' });
      expect(tools.some((t) => t.source === 'built-in')).toBe(false);
      const demoTools = await listWorkspaceTools(acme);
      expect(demoTools.some((t) => t.name === 'kb.search' && t.source === 'built-in')).toBe(true);
      expect(demoTools.some((t) => t.source === 'custom')).toBe(false);
      await expect(saveCustomTool(own, { ...input, name: 'kb.search' })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/built-in/) });
      await expect(saveCustomTool(own, { ...input, name: 'http.request' })).rejects.toMatchObject({ status: 400 });
      await expect(saveCustomTool(own, { ...input, name: 'Bad Name' })).rejects.toMatchObject({ status: 400 });
      await expect(saveCustomTool(own, { ...input, name: 'a', url: 'ftp://x' })).rejects.toMatchObject({ status: 400 });
      await expect(saveCustomTool(own, { ...input, name: 'a', parameters: { type: 'string' } })).rejects.toMatchObject({ status: 400 });
      await expect(saveCustomTool(own, { ...input, name: 'a', headers: { 'Bad Header': 'x' } })).rejects.toMatchObject({ status: 400 });
      await expect(saveCustomTool(own, { ...input, name: 'a', connectionId: '00000000-0000-4000-8000-000000000000' })).rejects.toMatchObject({ status: 400 });
      await deleteConnection(own, connection.id);
      const [row] = await withTenant(db, own.tenantId, (t) => t.select().from(schema.customTools));
      expect(row?.connectionId).toBeNull();
      await deleteCustomTool(own, saved.id);
    });

    it('saves an MCP server and lists its tools after the worker stores them', async () => {
      const saved = await saveMcpServer(own, { name: 'docs', url: 'https://mcp.example.com/mcp' });
      expect((await listMcpServers(own))[0]).toMatchObject({ name: 'docs', status: 'pending', tools: [] });
      await withTenant(db, own.tenantId, (t) =>
        t
          .update(schema.mcpServers)
          .set({ status: 'ready', tools: [{ name: 'search-docs', description: 'Search the docs.', inputSchema: { type: 'object' } }] })
          .where(eq(schema.mcpServers.id, saved.id)),
      );
      expect(await listWorkspaceTools(own)).toContainEqual({ name: 'docs.search-docs', description: 'Search the docs.', source: 'mcp' });
      await refreshMcpServer(own, saved.id);
      expect((await listMcpServers(own))[0]?.status).toBe('pending');
      const tool = { description: 'x', method: 'GET', url: 'https://a.example.com' };
      await expect(saveCustomTool(own, { ...tool, name: 'docs.search' })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/MCP server/) });
      await expect(saveMcpServer(own, { name: 'kb', url: 'https://mcp.example.com/mcp' })).rejects.toMatchObject({ status: 400 });
      await expect(saveMcpServer(own, { name: 'files', url: 'ftp://mcp.example.com' })).rejects.toMatchObject({ status: 400 });
      const custom = await saveCustomTool(own, { ...tool, name: 'crm2.find' });
      await expect(saveMcpServer(own, { name: 'crm2', url: 'https://mcp.example.com/mcp' })).rejects.toMatchObject({ status: 400 });
      await deleteCustomTool(own, custom.id);
      expect(await listMcpServers(acme)).toHaveLength(0);
      await deleteMcpServer(own, saved.id);
      expect(await listMcpServers(own)).toHaveLength(0);
    });

    it('keeps connections off in the demo workspace unless the environment turns them on', async () => {
      const before = process.env.SWITCHYARD_DEMO_EXTERNAL;
      try {
        delete process.env.SWITCHYARD_DEMO_EXTERNAL;
        await expect(saveConnection(acme, { name: 'demo_api', kind: 'bearer', host: 'api.example.com', secret: 'x' })).rejects.toMatchObject({ status: 403 });
        process.env.SWITCHYARD_DEMO_EXTERNAL = '1';
        const saved = await saveConnection(acme, { name: 'demo_api', kind: 'bearer', host: 'api.example.com', secret: 'x' });
        await deleteConnection(acme, saved.id);
      } finally {
        if (before === undefined) delete process.env.SWITCHYARD_DEMO_EXTERNAL;
        else process.env.SWITCHYARD_DEMO_EXTERNAL = before;
      }
    });
  });

  describe('demo and user workspaces', () => {
    let own: Ctx;
    let email: string;
    const position = { x: 0, y: 0 };
    const graphWith = (...steps: WorkflowGraph['nodes']): WorkflowGraph => ({
      nodes: [{ id: 'start', name: 'Start', type: 'trigger', position, config: { kind: 'manual' } }, ...steps, { id: 'out', name: 'Out', type: 'output', position, config: { template: 'Done' } }],
      edges: [],
      state: {},
    });
    const agent = (model: string, fallbacks?: { model: string }[]): WorkflowGraph['nodes'][number] => ({
      id: 'writer',
      name: 'Writer',
      type: 'agent',
      position,
      config: { persona: 'generic', instructions: '', prompt: '{{ $input.text }}', tools: [], model, fallbacks, retries: 2, timeoutMs: 20_000, writeState: {} },
    });
    const chaos = { failureRate: 0.5, malformedRate: 0.5, latencyMs: [100, 3000] as [number, number] };
    const storedChaos = (ctx: Ctx, runId: string) =>
      withTenant(db, ctx.tenantId, async (t) => (await t.select({ chaos: schema.runs.chaos }).from(schema.runs).where(eq(schema.runs.id, runId)))[0]!.chaos);

    beforeAll(async () => {
      email = `separate-${Date.now()}@example.com`;
      await provisionUser(db, { email, name: 'Separate Person' });
      own = ctxFor(db, await sessionFor(db, email));
    });

    it('marks only the seeded workspaces as demo workspaces', async () => {
      const demo = await sessionFor(db, 'demo@switchyard.dev', 'acme');
      expect(demo.active.demo).toBe(true);
      expect(demo.workspaces.every((w) => w.demo)).toBe(true);
      expect((await sessionFor(db, email)).active.demo).toBe(false);
    });

    it('starts a new account with no variables, no workflows and no sample tools', async () => {
      expect(await listVariables(own)).toEqual([]);
      expect(await listWorkflows(own)).toEqual([]);
      expect(await listWorkspaceTools(own)).toEqual([]);
    });

    it('makes a workflow from a template only in the demo workspace', async () => {
      await expect(createFromTemplate(own, 'support-ticket-triage')).rejects.toMatchObject({ status: 403, message: 'Templates are available only in the demo workspace.' });
      expect(await listWorkflows(own)).toEqual([]);
    });

    it('applies fault injection only in the demo workspace', async () => {
      const wf = await insertWorkflow(own, graphWith());
      const run = await startRun(own, wf.id, { input: { text: 'Hello' }, seed: 4812, chaos });
      expect(await storedChaos(own, run.id)).toEqual({ failureRate: 0, malformedRate: 0, latencyMs: [0, 0] });
      const demoRun = await startRun(acme, triageId, { input: { text: 'Hello' }, seed: 4812, chaos });
      expect(await storedChaos(acme, demoRun.id)).toEqual(chaos);
    });

    it('refuses a run with the simulated model or a sample tool outside the demo workspace', async () => {
      const key = await saveProviderKey(own, 'anthropic', 'Own key', 'sk-ant-api03-TESTTESTTESTTESTTEST4321');
      const noModel = await insertWorkflow(own, graphWith(agent('simulated')));
      await expect(startRun(own, noModel.id, { input: { text: 'Hello' } })).rejects.toMatchObject({ status: 400, message: 'The node "Writer" has no model. Select a model in the node settings.' });
      const noFallback = await insertWorkflow(own, graphWith(agent(key.id, [{ model: 'simulated' }])));
      await expect(startRun(own, noFallback.id, { input: { text: 'Hello' } })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/fallback with no model/) });
      const sampleTool = await insertWorkflow(
        own,
        graphWith({ id: 'search', name: 'Search', type: 'tool', position, config: { tool: 'kb.search', args: {}, retries: 2, timeoutMs: 10_000, writeState: {} } }),
      );
      await expect(startRun(own, sampleTool.id, { input: { text: 'Hello' } })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/uses the tool kb\.search/) });
      const real = await insertWorkflow(own, graphWith(agent(key.id)));
      const run = await startRun(own, real.id, { input: { text: 'Hello' } });
      expect(await jobsFor(own, run.id)).toHaveLength(1);
    });

    it('adds no member to the demo workspace', async () => {
      await expect(addMember(acme, email, 'viewer')).rejects.toMatchObject({ status: 403, message: 'The demo workspace does not accept new members.' });
      expect((await sessionFor(db, email)).workspaces).toHaveLength(1);
    });
  });

  describe('scheduled workflows', () => {
    const withCron = (graph: WorkflowGraph, cron: string): WorkflowGraph => ({
      ...graph,
      nodes: graph.nodes.map((n) => (n.type === 'schedule' ? { ...n, config: { ...n.config, cron } } : n)),
    });
    const scheduleRow = (ctx: Ctx, workflowId: string) =>
      withTenant(db, ctx.tenantId, async (t) => {
        const [row] = await t.select().from(schema.workflowSchedules).where(eq(schema.workflowSchedules.workflowId, workflowId));
        return row ?? null;
      });

    it('syncs the schedule row when a version is saved', async () => {
      const wf = await createFromTemplate(acme, 'daily-incident-digest');
      expect(await scheduleRow(acme, wf.id)).toMatchObject({ cron: '0 9 * * 1-5', timezone: 'UTC', tenantId: acme.tenantId });

      const { version } = await getWorkflow(acme, wf.id);
      await saveVersion(acme, wf.id, withCron(version.graph, '*/5 * * * *'));
      expect((await scheduleRow(acme, wf.id))?.cron).toBe('*/5 * * * *');

      await expect(saveVersion(acme, wf.id, withCron(version.graph, 'not a cron'))).rejects.toMatchObject({ status: 400 });
      expect((await getWorkflow(acme, wf.id)).workflow.currentVersion).toBe(2);

      const triggered: WorkflowGraph = {
        ...version.graph,
        nodes: version.graph.nodes.map((n) =>
          n.type === 'schedule' ? { id: n.id, name: 'Manual start', position: n.position, type: 'trigger', config: { kind: 'manual' } } : n,
        ),
      };
      await saveVersion(acme, wf.id, triggered);
      expect(await scheduleRow(acme, wf.id)).toBeNull();
    });

    it("keeps each workspace's schedules to itself", async () => {
      const wf = await createFromTemplate(acme, 'daily-incident-digest');
      const seen = await withTenant(db, globex.tenantId, (t) =>
        t.select().from(schema.workflowSchedules).where(eq(schema.workflowSchedules.workflowId, wf.id)),
      );
      expect(seen).toHaveLength(0);
      expect(await scheduleRow(acme, wf.id)).not.toBeNull();
    });
  });

  describe('authentication (OAuth provisioning)', () => {
    it('provisions a new user and a personal workspace with the owner role', async () => {
      const email = `new-${Date.now()}@example.com`;
      const user = await provisionUser(db, { email, name: 'New Person' });
      expect(user.email).toBe(email);
      const session = await sessionFor(db, email);
      expect(session.workspaces).toHaveLength(1);
      expect(session.active.role).toBe('owner');
      expect(session.user.id).toBe(user.id);
    });

    it('adds no second workspace when the same user signs in again', async () => {
      const email = `repeat-${Date.now()}@example.com`;
      const first = await provisionUser(db, { email, name: 'Repeat Person' });
      const again = await provisionUser(db, { email, name: 'Repeat Person' });
      expect(again.id).toBe(first.id);
      const session = await sessionFor(db, email);
      expect(session.workspaces).toHaveLength(1);
    });

    it('normalizes the email so mixed case maps to one account', async () => {
      const lower = `case-${Date.now()}@example.com`;
      const user = await provisionUser(db, { email: lower.toUpperCase(), name: 'Case Person' });
      const session = await sessionFor(db, lower);
      expect(session.user.id).toBe(user.id);
    });

    it('respects the AUTH_ALLOWED_EMAILS allowlist', () => {
      const prev = process.env.AUTH_ALLOWED_EMAILS;
      process.env.AUTH_ALLOWED_EMAILS = 'ok@example.com, Second@Example.com';
      try {
        expect(isEmailAllowed('ok@example.com')).toBe(true);
        expect(isEmailAllowed('SECOND@example.com')).toBe(true);
        expect(isEmailAllowed('nope@example.com')).toBe(false);
      } finally {
        if (prev === undefined) delete process.env.AUTH_ALLOWED_EMAILS;
        else process.env.AUTH_ALLOWED_EMAILS = prev;
      }
    });

    it('allows every email when no allowlist is set', () => {
      const prev = process.env.AUTH_ALLOWED_EMAILS;
      delete process.env.AUTH_ALLOWED_EMAILS;
      try {
        expect(isEmailAllowed('anyone@example.com')).toBe(true);
      } finally {
        if (prev !== undefined) process.env.AUTH_ALLOWED_EMAILS = prev;
      }
    });
  });
});
