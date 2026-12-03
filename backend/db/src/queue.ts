import { sql } from 'drizzle-orm';
import { fromDrizzle, PgBoss, type ConstructorOptions, type Queue } from 'pg-boss';
import type { TenantTx } from './client';

export const RUN_EXECUTE = 'run.execute';
export const RUN_DEAD = 'run.execute.dead';
export const WORKFLOW_SCHEDULE = 'workflow.schedule';
export const RUN_CANCEL_CHANNEL = 'switchyard_run_cancel';

export type RunJob = { tenantId: string; runId: string };
export type ScheduleJob = { tenantId: string; workflowId: string };
export type ScheduleSpec = { cron: string; timezone: string };

export type BossRole = 'worker' | 'sender' | 'migrator';

const queues: Queue[] = [
  { name: RUN_DEAD, retryLimit: 3, retryDelay: 10, retryBackoff: true, expireInSeconds: 300 },
  {
    name: RUN_EXECUTE,
    retryLimit: 2,
    retryDelay: 5,
    retryBackoff: true,
    retryDelayMax: 120,
    expireInSeconds: 900,
    deadLetter: RUN_DEAD,
  },
  { name: WORKFLOW_SCHEDULE, retryLimit: 1, retryDelay: 10, expireInSeconds: 120 },
];

const roleOptions: Record<BossRole, Partial<ConstructorOptions>> = {
  worker: { migrate: false, supervise: true, schedule: true },
  sender: { migrate: false, supervise: false, schedule: false, max: 2 },
  migrator: { migrate: true, supervise: false, schedule: false, max: 2 },
};

export function createBoss(role: BossRole, url = process.env.DATABASE_URL): PgBoss {
  if (!url) throw new Error('DATABASE_URL is not set.');
  const boss = new PgBoss({
    connectionString: url,
    ssl: /sslmode=require/.test(url) ? { rejectUnauthorized: true } : undefined,
    application_name: `switchyard-${role}`,
    ...roleOptions[role],
  });
  boss.on('error', (err) => console.error(`pg-boss ${role}:`, err));
  return boss;
}

export async function ensureQueues(boss: PgBoss) {
  for (const { name, ...options } of queues) {
    if (await boss.getQueue(name)) await boss.updateQueue(name, options);
    else await boss.createQueue(name, options);
  }
}

const holder = globalThis as unknown as { __switchyardBoss?: Promise<PgBoss> };

export function useBoss(boss: PgBoss) {
  holder.__switchyardBoss = Promise.resolve(boss);
}

export function getBoss(): Promise<PgBoss> {
  holder.__switchyardBoss ??= createBoss('sender')
    .start()
    .catch((err: unknown) => {
      holder.__switchyardBoss = undefined;
      throw err;
    });
  return holder.__switchyardBoss;
}

export async function stopBoss() {
  const pending = holder.__switchyardBoss;
  holder.__switchyardBoss = undefined;
  if (pending) await (await pending).stop({ graceful: true, close: true });
}

const via = (tx: TenantTx) => ({ db: fromDrizzle(tx, sql) });

export async function enqueueRun(tx: TenantTx, job: RunJob) {
  const boss = await getBoss();
  await boss.send(RUN_EXECUTE, job, via(tx));
}

export async function syncSchedule(tx: TenantTx, job: ScheduleJob, spec: ScheduleSpec | null) {
  const boss = await getBoss();
  if (spec) {
    await boss.schedule(WORKFLOW_SCHEDULE, spec.cron, job, { tz: spec.timezone, key: job.workflowId, missed: 'once', ...via(tx) });
  } else {
    await boss.unschedule(WORKFLOW_SCHEDULE, job.workflowId, via(tx));
  }
}

export async function queueDepth(boss: PgBoss) {
  const queue = await boss.getQueue(RUN_EXECUTE);
  return { queued: queue?.queuedCount ?? 0, active: queue?.activeCount ?? 0, failed: queue?.failedCount ?? 0 };
}

export async function nextOccurrences(spec: ScheduleSpec, count = 3): Promise<Date[]> {
  const boss = await getBoss();
  return boss.previewSchedule(spec.cron, { tz: spec.timezone, count });
}
