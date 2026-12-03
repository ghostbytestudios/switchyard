import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import {
  ApiError,
  cancelRun,
  createApiKey,
  createFromTemplate,
  ctxFor,
  decideApproval,
  getRun,
  getWorkflow,
  isEmailAllowed,
  listProviderKeys,
  listRunEvents,
  listAudit,
  listWorkflows,
  provisionUser,
  saveProviderKey,
  saveVersion,
  sessionFor,
  startRun,
  triggerWithApiKey,
  type Ctx,
} from '@switchyard/api';
import type { Job } from 'pg-boss';
import type { WorkflowGraph } from '@switchyard/shared';
import {
  createDb,
  enqueueRun,
  getBoss,
  RUN_EXECUTE,
  schema,
  stopBoss,
  withTenant,
  WORKFLOW_SCHEDULE,
  type RunJob,
  type ScheduleJob,
} from '@switchyard/db';
import { createHandlers } from '../src/handlers';
import { stopCancelListener } from '../src/cancellation';

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('backend against Postgres', () => {
  const { db, pool } = createDb(url);
  let acme: Ctx;
  let globex: Ctx;
  let approver: Ctx;
  let triageId: string;
  let incidentId: string;

  beforeAll(async () => {
    acme = ctxFor(db, await sessionFor(db, 'demo@switchyard.dev', 'acme'));
    globex = ctxFor(db, await sessionFor(db, 'demo@switchyard.dev', 'globex'));
    approver = ctxFor(db, await sessionFor(db, 'approver@switchyard.dev', 'acme'));
    const wfs = await listWorkflows(acme);
    triageId = wfs.find((w) => w.name === 'Support ticket triage')!.id;
    incidentId = wfs.find((w) => w.name === 'Incident summary')!.id;
  });

  afterAll(async () => {
    await stopBoss();
    await stopCancelListener();
    await pool.end();
  });

  const handlers = createHandlers(db);

  async function drainQueue<T extends object>(name: string, handle: (jobs: Job<T>[]) => Promise<void>) {
    const boss = await getBoss();
    for (let jobs = await boss.fetch<T>(name); jobs.length > 0; jobs = await boss.fetch<T>(name)) {
      await handle(jobs);
      await boss.complete(name, jobs.map((j) => j.id));
    }
  }

  const drain = () => drainQueue<RunJob>(RUN_EXECUTE, handlers.run);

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
      expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
      expect(await listRunEvents(globex, run.id)).toHaveLength(0);
    });

    it('sends a rejected draft back to revise, then approves the revision', async () => {
      const run = await startRun(acme, triageId, {
        input: { text: 'I was charged twice for invoice INV-2291, please refund it. dana@example.com' },
        seed: 4812,
      });
      await drain();
      expect((await getRun(acme, run.id)).status).toBe('waiting');

      await decideApproval(approver, run.id, 'approve', 'rejected', 'Too terse');
      await drain();
      const revised = await getRun(acme, run.id);
      expect(revised.status).toBe('waiting');
      expect((revised.snapshot as { revisions?: Record<string, number> }).revisions?.approve).toBe(1);

      await decideApproval(approver, run.id, 'approve', 'approved', 'Better');
      await drain();
      const done = await getRun(acme, run.id);
      expect(done.status).toBe('succeeded');

      const events = await listRunEvents(acme, run.id);
      expect(events.some((e) => e.type === 'loop.revise')).toBe(true);
      expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
    });
  });

  describe('cancellation', () => {
    it('aborts a running run when a cancel is notified', async () => {
      const run = await startRun(acme, incidentId, {
        input: { text: 'A long incident with repeated 502 errors' },
        seed: 4812,
        chaos: { failureRate: 0, malformedRate: 0, latencyMs: [400, 700] },
      });
      const boss = await getBoss();
      const [job] = await boss.fetch<RunJob>(RUN_EXECUTE);
      expect(job?.data.runId).toBe(run.id);
      await boss.complete(RUN_EXECUTE, job!.id);

      const running = handlers.run([job!]);
      await new Promise((r) => setTimeout(r, 200));
      await cancelRun(acme, run.id);
      await running;

      expect((await getRun(acme, run.id)).status).toBe('cancelled');
      const events = await listRunEvents(acme, run.id);
      expect(events.at(-1)).toMatchObject({ type: 'run.completed', status: 'cancelled' });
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

  describe('scheduled workflows', () => {
    const withCron = (graph: WorkflowGraph, cron: string): WorkflowGraph => ({
      ...graph,
      nodes: graph.nodes.map((n) => (n.type === 'schedule' ? { ...n, config: { ...n.config, cron } } : n)),
    });
    const findSchedule = async (workflowId: string) => (await getBoss()).getSchedule(WORKFLOW_SCHEDULE, workflowId);

    it('syncs the pg-boss schedule when a version is saved', async () => {
      const wf = await createFromTemplate(acme, 'daily-incident-digest');
      const created = await findSchedule(wf.id);
      expect(created).toMatchObject({ cron: '0 9 * * 1-5', timezone: 'UTC', data: { tenantId: acme.tenantId, workflowId: wf.id } });

      const { version } = await getWorkflow(acme, wf.id);
      await saveVersion(acme, wf.id, withCron(version.graph, '*/5 * * * *'));
      expect((await findSchedule(wf.id))?.cron).toBe('*/5 * * * *');

      await expect(saveVersion(acme, wf.id, withCron(version.graph, 'not a cron'))).rejects.toMatchObject({ status: 400 });
      expect((await getWorkflow(acme, wf.id)).workflow.currentVersion).toBe(2);

      const triggered: WorkflowGraph = {
        ...version.graph,
        nodes: version.graph.nodes.map((n) =>
          n.type === 'schedule' ? { id: n.id, name: 'Manual start', position: n.position, type: 'trigger', config: { kind: 'manual' } } : n,
        ),
      };
      await saveVersion(acme, wf.id, triggered);
      expect(await findSchedule(wf.id)).toBeNull();
    });

    it("keeps each workspace's schedules and jobs to itself", async () => {
      const wf = await createFromTemplate(acme, 'daily-incident-digest');
      const seen = await withTenant(db, globex.tenantId, (t) => t.execute(sql`select key from pgboss.schedule`));
      expect(seen.rows.map((r) => r.key)).not.toContain(wf.id);
      await expect(
        withTenant(db, acme.tenantId, (t) => enqueueRun(t, { tenantId: globex.tenantId, runId: wf.id })),
      ).rejects.toSatisfy((err: Error) => /row-level security/.test(`${err.message} ${(err.cause as Error | undefined)?.message}`));
      await (await getBoss()).unschedule(WORKFLOW_SCHEDULE, wf.id);
    });

    it('starts a run as the schedule when its job arrives, and audits it', async () => {
      const wf = await createFromTemplate(acme, 'daily-incident-digest');
      await (await getBoss()).unschedule(WORKFLOW_SCHEDULE, wf.id);
      await (await getBoss()).send(WORKFLOW_SCHEDULE, { tenantId: acme.tenantId, workflowId: wf.id } satisfies ScheduleJob);
      await drainQueue<ScheduleJob>(WORKFLOW_SCHEDULE, handlers.schedule);
      await drain();

      const [run] = (await getWorkflow(acme, wf.id)).recentRuns;
      expect(run?.status).toBe('succeeded');
      const full = await getRun(acme, run!.id);
      expect(full.createdBy).toBeNull();
      expect(full.input).toEqual({ text: 'Daily digest for the api service.' });
      const entry = (await listAudit(acme)).find((a) => a.action === 'run.started' && a.target === run!.id);
      expect(entry).toMatchObject({ actor: null, data: { via: 'schedule', workflowId: wf.id } });
    });

    it('marks a run failed when its job reaches the dead-letter queue', async () => {
      const run = await startRun(acme, triageId, { input: { text: 'dead letter' } });
      const boss = await getBoss();
      const [job] = await boss.fetch<RunJob>(RUN_EXECUTE);
      expect(job?.data.runId).toBe(run.id);
      await boss.complete(RUN_EXECUTE, job!.id);
      await handlers.dead([job!]);
      expect(await getRun(acme, run.id)).toMatchObject({ status: 'failed', error: 'The run failed after every retry.' });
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
