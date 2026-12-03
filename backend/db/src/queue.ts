import { sql } from 'drizzle-orm';
import type { Db, TenantTx } from './client';
import { jobs } from './schema';

/**
 * A durable job queue in Postgres, about sixty lines instead of a Redis
 * dependency. Enqueueing happens in the same transaction as the write that
 * caused it, so a run row never exists without its job (or the other way).
 *
 * Workers claim with FOR UPDATE SKIP LOCKED, so any number of them can poll
 * without double-processing. A job whose worker died is re-queued once its
 * lock is older than the stale timeout.
 */

export type JobKind = 'run.execute';
export type Job = { id: number; tenantId: string; kind: JobKind; payload: Record<string, unknown>; attempts: number };

export const MAX_ATTEMPTS = 3;

export async function enqueue(tx: TenantTx, tenantId: string, kind: JobKind, payload: Record<string, unknown>) {
  // No RETURNING: the app role may insert jobs but not read them.
  await tx.insert(jobs).values({ tenantId, kind, payload });
}

export async function claim(db: Db): Promise<Job | null> {
  const { rows } = await db.execute<{
    id: string;
    tenant_id: string;
    kind: JobKind;
    payload: Record<string, unknown>;
    attempts: number;
  }>(sql`
    update jobs set status = 'running', locked_at = now(), attempts = attempts + 1
    where id = (
      select id from jobs
      where status = 'queued' and run_at <= now()
      order by run_at
      for update skip locked
      limit 1
    )
    returning id, tenant_id, kind, payload, attempts
  `);
  const row = rows[0];
  if (!row) return null;
  return { id: Number(row.id), tenantId: row.tenant_id, kind: row.kind, payload: row.payload, attempts: row.attempts };
}

export async function complete(db: Db, id: number) {
  await db.execute(sql`update jobs set status = 'done', locked_at = null where id = ${id}`);
}

/** Retry with backoff, or give up after MAX_ATTEMPTS. Returns true if the job is dead. */
export async function fail(db: Db, job: Job, error: string): Promise<boolean> {
  const dead = job.attempts >= MAX_ATTEMPTS;
  const delaySeconds = 2 ** job.attempts * 5;
  await db.execute(sql`
    update jobs set
      status = ${dead ? 'dead' : 'queued'},
      locked_at = null,
      last_error = ${error.slice(0, 2000)},
      run_at = now() + make_interval(secs => ${delaySeconds})
    where id = ${job.id}
  `);
  return dead;
}

export async function requeueStale(db: Db, staleAfterSeconds = 300) {
  await db.execute(sql`
    update jobs set status = 'queued', locked_at = null
    where status = 'running' and locked_at < now() - make_interval(secs => ${staleAfterSeconds})
  `);
}

export async function queueDepth(db: Db): Promise<number> {
  const { rows } = await db.execute<{ n: string }>(sql`select count(*) as n from jobs where status = 'queued'`);
  return Number(rows[0]?.n ?? 0);
}
