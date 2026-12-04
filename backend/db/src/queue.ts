import { eq } from 'drizzle-orm';
import cronParser from 'cron-parser';
import type { TenantTx } from './client';
import * as schema from './schema';

export const RUN_EXECUTE = 'run.execute';
export const RUN_CANCEL_CHANNEL = 'switchyard_run_cancel';

export type RunJob = { tenantId: string; runId: string };
export type ScheduleJob = { tenantId: string; workflowId: string };
export type ScheduleSpec = { cron: string; timezone: string };

export async function enqueueRun(tx: TenantTx, job: RunJob) {
  await tx.insert(schema.jobs).values({ tenantId: job.tenantId, kind: RUN_EXECUTE, payload: { runId: job.runId } });
}

export async function syncSchedule(tx: TenantTx, job: ScheduleJob, spec: ScheduleSpec | null) {
  if (spec) {
    await tx
      .insert(schema.workflowSchedules)
      .values({ workflowId: job.workflowId, tenantId: job.tenantId, cron: spec.cron, timezone: spec.timezone })
      .onConflictDoUpdate({
        target: schema.workflowSchedules.workflowId,
        set: { cron: spec.cron, timezone: spec.timezone, nextRunAt: null, updatedAt: new Date() },
      });
  } else {
    await tx.delete(schema.workflowSchedules).where(eq(schema.workflowSchedules.workflowId, job.workflowId));
  }
}

export async function nextOccurrences(spec: ScheduleSpec, count = 3): Promise<Date[]> {
  const interval = cronParser.parseExpression(spec.cron, { tz: spec.timezone });
  const out: Date[] = [];
  for (let i = 0; i < count; i++) out.push(interval.next().toDate());
  return out;
}
