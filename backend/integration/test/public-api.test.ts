import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  cancelPublicRun,
  createApiKey,
  ctxFor,
  ctxForApiKey,
  decidePublicApproval,
  getPublicRun,
  listPublicRunEvents,
  listPublicRuns,
  listPublicWorkflows,
  provisionUser,
  sessionFor,
  startPublicRun,
  startPublicRunAndWait,
  waitForPublicRun,
  waitSeconds,
  type Ctx,
} from '@switchyard/api';
import { workflowGraph } from '@switchyard/shared';
import { createDb, schema, withTenant } from '@switchyard/db';

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('the public API against Postgres', () => {
  const { db, pool } = createDb(url);
  let owner: Ctx;
  let other: Ctx;
  let api: Ctx;
  let key: string;
  let workflowId: string;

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

  const insertWorkflow = (ctx: Ctx) =>
    withTenant(db, ctx.tenantId, async (t) => {
      const [wf] = await t.insert(schema.workflows).values({ tenantId: ctx.tenantId, name: 'Request approval', sampleInput: { text: '' } }).returning();
      await t.insert(schema.workflowVersions).values({ tenantId: ctx.tenantId, workflowId: wf!.id, version: 1, graph: approvalGraph });
      return wf!;
    });

  const setRun = (ctx: Ctx, runId: string, values: Partial<typeof schema.runs.$inferInsert>) =>
    withTenant(db, ctx.tenantId, (t) => t.update(schema.runs).set(values).where(eq(schema.runs.id, runId)));

  beforeAll(async () => {
    const stamp = Date.now();
    await provisionUser(db, { email: `api-${stamp}@example.com`, name: 'API Person' });
    await provisionUser(db, { email: `api-other-${stamp}@example.com`, name: 'Other Person' });
    owner = ctxFor(db, await sessionFor(db, `api-${stamp}@example.com`));
    other = ctxFor(db, await sessionFor(db, `api-other-${stamp}@example.com`));
    workflowId = (await insertWorkflow(owner)).id;
    key = (await createApiKey(owner, 'Integration test')).key;
    api = await ctxForApiKey(db, key);
  });

  afterAll(async () => {
    await pool.end();
  });

  describe('runs', () => {
    it('lists the workflows of the workspace of the key only', async () => {
      const mine = await listPublicWorkflows(api);
      expect(mine).toEqual([expect.objectContaining({ id: workflowId, name: 'Request approval', version: 1 })]);
      const theirs = await listPublicWorkflows(await ctxForApiKey(db, (await createApiKey(other, 'Other')).key));
      expect(theirs.map((item) => item.id)).not.toContain(workflowId);
    });

    it('starts a run with text or an object as the input and reads it back', async () => {
      const fromText = await startPublicRun(api, workflowId, { input: 'Login is broken' });
      expect(fromText).toMatchObject({ workflowId, status: 'queued', input: { text: 'Login is broken' }, output: null, error: null, approvals: [] });
      const fromObject = await startPublicRun(api, workflowId, { input: { ticket: 42 } });
      expect(fromObject.input).toEqual({ ticket: 42, text: '' });
      expect(await getPublicRun(api, fromText.id)).toMatchObject({ id: fromText.id, status: 'queued' });
      const listed = await listPublicRuns(api, workflowId, 1);
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({ id: fromObject.id, costUsd: 0 });
    });

    it('answers 404 for an id of a different workspace and for text that is not an id', async () => {
      const theirs = await ctxForApiKey(db, (await createApiKey(other, 'Other 2')).key);
      const run = await startPublicRun(api, workflowId, {});
      await expect(getPublicRun(theirs, run.id)).rejects.toMatchObject({ status: 404 });
      await expect(startPublicRun(theirs, workflowId, {})).rejects.toMatchObject({ status: 404 });
      await expect(cancelPublicRun(theirs, run.id)).rejects.toMatchObject({ status: 404 });
      await expect(getPublicRun(api, 'abc')).rejects.toMatchObject({ status: 404 });
      await expect(startPublicRun(api, 'abc', {})).rejects.toMatchObject({ status: 404 });
      await expect(listPublicRunEvents(api, 'abc')).rejects.toMatchObject({ status: 404 });
    });

    it('refuses a request body that is not correct', async () => {
      await expect(startPublicRun(api, workflowId, { input: 5 })).rejects.toMatchObject({ status: 400 });
      await expect(startPublicRun(api, workflowId, { input: ['a'] })).rejects.toMatchObject({ status: 400 });
      await expect(startPublicRun(api, workflowId, { seed: 1.5 })).rejects.toMatchObject({ status: 400 });
    });

    it('cancels a run one time', async () => {
      const run = await startPublicRun(api, workflowId, {});
      expect(await cancelPublicRun(api, run.id)).toMatchObject({ id: run.id, status: 'cancelled' });
      await expect(cancelPublicRun(api, run.id)).rejects.toMatchObject({ status: 409 });
    });

    it('gives the events of a run in pages', async () => {
      const run = await startPublicRun(api, workflowId, {});
      await withTenant(db, api.tenantId, (t) =>
        t.insert(schema.runEvents).values(
          [0, 1, 2].map((seq) => ({
            tenantId: api.tenantId,
            runId: run.id,
            seq,
            type: 'node.started',
            nodeId: 'n',
            t: seq,
            body: { type: 'node.started', nodeId: 'n', t: seq },
          })),
        ),
      );
      const first = await listPublicRunEvents(api, run.id, 0, 2);
      expect(first.events.map((event) => event.seq)).toEqual([0, 1]);
      expect(first.done).toBe(false);
      const second = await listPublicRunEvents(api, run.id, first.next, 2);
      expect(second.events.map((event) => event.seq)).toEqual([2]);
      expect(second.done).toBe(false);
      await setRun(api, run.id, { status: 'succeeded', finishedAt: new Date() });
      expect((await listPublicRunEvents(api, run.id, second.next, 2)).done).toBe(true);
    });
  });

  describe('wait for the result', () => {
    it('limits the wait time to the maximum of the installation', () => {
      expect(waitSeconds(undefined, 20)).toBe(0);
      expect(waitSeconds(0, 20)).toBe(0);
      expect(waitSeconds(5, 20)).toBe(5);
      expect(waitSeconds(60, 20)).toBe(20);
      expect(waitSeconds(60, 0)).toBe(0);
      expect(waitSeconds(600, 900)).toBe(300);
    });

    it('returns the run in its current state when the wait time ends', async () => {
      const started = Date.now();
      const run = await startPublicRunAndWait(api, workflowId, { wait: 0.6 }, 20);
      expect(run.status).toBe('queued');
      expect(Date.now() - started).toBeGreaterThanOrEqual(500);
      expect(Date.now() - started).toBeLessThan(5000);
    });

    it('refuses a wait time that is not correct, and does not start a run then', async () => {
      const before = (await listPublicRuns(api, workflowId, 100)).length;
      await expect(startPublicRunAndWait(api, workflowId, { wait: -1 }, 20)).rejects.toMatchObject({ status: 400 });
      await expect(startPublicRunAndWait(api, workflowId, { wait: 301 }, 20)).rejects.toMatchObject({ status: 400 });
      await expect(startPublicRunAndWait(api, workflowId, { wait: 'long' }, 20)).rejects.toMatchObject({ status: 400 });
      expect((await listPublicRuns(api, workflowId, 100)).length).toBe(before);
    });

    it('does not wait when the installation sets the maximum to 0', async () => {
      const started = Date.now();
      expect((await startPublicRunAndWait(api, workflowId, { wait: 30 }, 0)).status).toBe('queued');
      expect(Date.now() - started).toBeLessThan(3000);
    });

    it('returns the output as soon as the run ends', async () => {
      const run = await startPublicRun(api, workflowId, {});
      const started = Date.now();
      setTimeout(() => void setRun(api, run.id, { status: 'succeeded', output: { text: 'Done' }, tokens: 12, finishedAt: new Date() }), 300);
      const done = await waitForPublicRun(api, run.id, 10);
      expect(done).toMatchObject({ status: 'succeeded', output: { text: 'Done' }, tokens: 12 });
      expect(done.finishedAt).toBeTruthy();
      expect(Date.now() - started).toBeLessThan(5000);
    });

    it('stops the wait when the caller closes the connection', async () => {
      const run = await startPublicRun(api, workflowId, {});
      const controller = new AbortController();
      const started = Date.now();
      setTimeout(() => controller.abort(), 200);
      expect((await waitForPublicRun(api, run.id, 10, controller.signal)).status).toBe('queued');
      expect(Date.now() - started).toBeLessThan(5000);
    });
  });

  describe('approvals', () => {
    it('shows the approval that a run waits for and takes the decision', async () => {
      const run = await startPublicRun(api, workflowId, {});
      const version = await withTenant(db, api.tenantId, async (t) => {
        const [row] = await t.select().from(schema.runs).where(eq(schema.runs.id, run.id));
        const [v] = await t.select().from(schema.workflowVersions).where(eq(schema.workflowVersions.id, row!.versionId));
        return v!;
      });
      const approval = version.graph.nodes.find((node) => node.type === 'approval')!;
      await setRun(api, run.id, { status: 'waiting', snapshot: { nodes: { [approval.id]: { status: 'waiting' } }, revisions: {} } });

      const waiting = await getPublicRun(api, run.id);
      expect(waiting.status).toBe('waiting');
      expect(waiting.approvals).toEqual([{ nodeId: approval.id, name: approval.name, message: expect.any(String) }]);

      await expect(decidePublicApproval(api, run.id, { nodeId: approval.id, decision: 'maybe' })).rejects.toMatchObject({ status: 400 });
      await expect(decidePublicApproval(api, run.id, { decision: 'approved' })).rejects.toMatchObject({ status: 400 });
      await expect(decidePublicApproval(api, run.id, { nodeId: 'nope', decision: 'approved' })).rejects.toMatchObject({ status: 409 });

      const decided = await decidePublicApproval(api, run.id, { nodeId: approval.id, decision: 'approved', comment: 'Good' });
      expect(decided).toMatchObject({ status: 'queued', approvals: [] });
      const rows = await withTenant(db, api.tenantId, (t) => t.select().from(schema.approvals).where(eq(schema.approvals.runId, run.id)));
      expect(rows).toEqual([expect.objectContaining({ nodeId: approval.id, decision: 'approved', comment: 'Good', decidedBy: null })]);
      await expect(decidePublicApproval(api, run.id, { nodeId: approval.id, decision: 'approved' })).rejects.toMatchObject({ status: 409 });
    });
  });
});
