import { and, eq, inArray } from 'drizzle-orm';
import type { Job } from 'pg-boss';
import { startScheduledRun } from '@switchyard/api';
import { RUN_DEAD, RUN_EXECUTE, schema, withTenant, WORKFLOW_SCHEDULE, type Db, type RunJob, type ScheduleJob } from '@switchyard/db';
import { redact } from '@switchyard/keyvault';
import { processRun } from './runner';

export const WORKER_QUEUES = { run: RUN_EXECUTE, dead: RUN_DEAD, schedule: WORKFLOW_SCHEDULE } as const;

const open = ['queued', 'running'] as const;

export function createHandlers(db: Db) {
  async function run(jobs: Job<RunJob>[]) {
    for (const job of jobs) {
      const { tenantId, runId } = job.data;
      try {
        const status = await processRun(db, tenantId, runId);
        console.log(`run ${runId} -> ${status ?? 'skipped'}`);
      } catch (err) {
        const message = redact(err instanceof Error ? err.message : String(err));
        console.error(`run ${runId} failed on attempt ${job.retryCount + 1}: ${message}`);
        await withTenant(db, tenantId, (t) =>
          t.update(schema.runs).set({ error: message }).where(eq(schema.runs.id, runId)),
        ).catch(() => {});
        throw err;
      }
    }
  }

  async function dead(jobs: Job<RunJob>[]) {
    for (const job of jobs) {
      const { tenantId, runId } = job.data;
      await withTenant(db, tenantId, async (t) => {
        const [row] = await t.select({ error: schema.runs.error }).from(schema.runs).where(eq(schema.runs.id, runId));
        await t
          .update(schema.runs)
          .set({ status: 'failed', error: row?.error ?? 'The run failed after every retry.', finishedAt: new Date() })
          .where(and(eq(schema.runs.id, runId), inArray(schema.runs.status, [...open])));
      });
      console.error(`run ${runId} moved to the dead-letter queue and is marked failed`);
    }
  }

  async function schedule(jobs: Job<ScheduleJob>[]) {
    for (const job of jobs) {
      const run = await startScheduledRun(db, job.data);
      console.log(
        run ? `schedule ${job.data.workflowId} started run ${run.id}` : `schedule ${job.data.workflowId} has no schedule node, skipped`,
      );
    }
  }

  return { run, dead, schedule };
}
