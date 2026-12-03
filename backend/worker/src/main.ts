import { createServer } from 'node:http';
import { eq } from 'drizzle-orm';
import { claim, complete, createDb, fail, queueDepth, requeueStale, schema, withTenant } from '@switchyard/db';
import { redact } from '@switchyard/keyvault';
import { processRun } from './runner';

/**
 * The worker: claims jobs from Postgres and runs workflows.
 *
 * It also serves GET /health so it can run as a free Render web service. A
 * free service sleeps when idle; the frontend pings /health to wake it, and
 * jobs queued meanwhile are waiting in Postgres, so nothing is lost.
 */

const { db, pool } = createDb();
const port = Number(process.env.PORT ?? 8787);
const concurrency = Number(process.env.WORKER_CONCURRENCY ?? 4);
let active = 0;
let stopping = false;

const server = createServer(async (req, res) => {
  if (req.url === '/health') {
    const depth = await queueDepth(db).catch(() => -1);
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    res.end(JSON.stringify({ ok: true, active, queued: depth }));
    return;
  }
  res.writeHead(404).end();
});
server.listen(port, () => console.log(`worker listening on :${port}, concurrency ${concurrency}`));

async function handle(job: NonNullable<Awaited<ReturnType<typeof claim>>>) {
  const runId = String(job.payload.runId);
  try {
    const status = await processRun(db, job.tenantId, runId);
    await complete(db, job.id);
    console.log(`run ${runId} -> ${status ?? 'skipped'}`);
  } catch (err) {
    const message = redact(err instanceof Error ? err.message : String(err));
    const dead = await fail(db, job, message);
    console.error(`run ${runId} failed (attempt ${job.attempts}${dead ? ', giving up' : ''}): ${message}`);
    if (dead) {
      await withTenant(db, job.tenantId, (t) =>
        t.update(schema.runs).set({ status: 'failed', error: message, finishedAt: new Date() }).where(eq(schema.runs.id, runId)),
      );
    }
  } finally {
    active--;
  }
}

async function loop() {
  let idle = 250;
  let lastStaleCheck = 0;
  while (!stopping) {
    if (Date.now() - lastStaleCheck > 60_000) {
      lastStaleCheck = Date.now();
      await requeueStale(db).catch((e) => console.error('requeue failed', e));
    }
    if (active >= concurrency) {
      await new Promise((r) => setTimeout(r, 100));
      continue;
    }
    const job = await claim(db).catch((e) => {
      console.error('claim failed', e);
      return null;
    });
    if (job) {
      active++;
      idle = 250;
      void handle(job);
      continue;
    }
    await new Promise((r) => setTimeout(r, idle));
    idle = Math.min(idle * 2, 5_000);
  }
}

async function shutdown() {
  stopping = true;
  server.close();
  while (active > 0) await new Promise((r) => setTimeout(r, 100));
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

void loop();
