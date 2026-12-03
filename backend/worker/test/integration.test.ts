import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import {
  ApiError,
  createApiKey,
  ctxFor,
  decideApproval,
  getRun,
  getWorkflow,
  listProviderKeys,
  listRunEvents,
  listWorkflows,
  saveProviderKey,
  sessionFor,
  startRun,
  triggerWithApiKey,
  type Ctx,
} from '@switchyard/api';
import { claim, complete, createDb, schema, withTenant } from '@switchyard/db';
import { processRun } from '../src/runner';

/**
 * Runs against a real Postgres with migrations and seed applied:
 *   npm run db:up && npm run db:migrate && npm run db:seed
 * Skipped when DATABASE_URL is not set.
 */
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

  /** Drain the queue the way the worker does. */
  async function drain() {
    for (let job = await claim(db); job; job = await claim(db)) {
      await processRun(db, job.tenantId, String(job.payload.runId));
      await complete(db, job.id);
    }
  }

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

  describe('a full run with approval', () => {
    it('pauses for approval, resumes when approved, and records every step', async () => {
      const run = await startRun(acme, triageId, {
        input: { text: 'I was charged twice for invoice INV-2291, please refund it. dana@example.com' },
        seed: 4812,
        chaos: { failureRate: 0.3, malformedRate: 0.2, latencyMs: [0, 5] },
      });
      await drain();

      const paused = await getRun(acme, run.id);
      expect(paused.status).toBe('waiting');

      await decideApproval(approver, run.id, 'approve', 'approved', 'Looks good');
      await drain();

      const done = await getRun(acme, run.id);
      expect(done.status).toBe('succeeded');
      expect(String(done.output)).toContain('INV-2291');

      const events = await listRunEvents(acme, run.id);
      const types = events.map((e) => e.type);
      expect(types.filter((t) => t === 'run.started')).toHaveLength(2);
      expect(types).toContain('node.waiting');
      expect(events.at(-1)).toMatchObject({ type: 'run.completed', status: 'succeeded' });
      // Sequence numbers are gapless across the pause.
      expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
      // The other workspace cannot read these events.
      expect(await listRunEvents(globex, run.id)).toHaveLength(0);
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

    it('starts a run from a webhook with a workspace API key', async () => {
      const { key } = await createApiKey(acme, 'test hook');
      const run = await triggerWithApiKey(db, key, triageId, { input: { text: 'Login is broken' } });
      expect(run.id).toBeTruthy();
      await expect(triggerWithApiKey(db, 'sy_wrong', triageId, { input: { text: 'x' } })).rejects.toMatchObject({ status: 401 });
      await drain();
    });
  });
});
