import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  cancelPublicRun,
  createApiKey,
  createFromTemplate,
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
  type Ctx,
} from '@switchyard/api';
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

  const setRun = (ctx: Ctx, runId: string, values: Partial<typeof schema.runs.$inferInsert>) =>
    withTenant(db, ctx.tenantId, (t) => t.update(schema.runs).set(values).where(eq(schema.runs.id, runId)));

  beforeAll(async () => {
    const stamp = Date.now();
    await provisionUser(db, { email: `api-${stamp}@example.com`, name: 'API Person' });
    await provisionUser(db, { email: `api-other-${stamp}@example.com`, name: 'Other Person' });
    owner = ctxFor(db, await sessionFor(db, `api-${stamp}@example.com`));
    other = ctxFor(db, await sessionFor(db, `api-other-${stamp}@example.com`));
    workflowId = (await createFromTemplate(owner, 'support-ticket-triage')).id;
    key = (await createApiKey(owner, 'Integration test')).key;
    api = await ctxForApiKey(db, key);
  });

  afterAll(async () => {
    await pool.end();
  });

  describe('runs', () => {
    it('lists the workflows of the workspace of the key only', async () => {
      const mine = await listPublicWorkflows(api);
      expect(mine).toEqual([expect.objectContaining({ id: workflowId, name: 'Support ticket triage', version: 1 })]);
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
