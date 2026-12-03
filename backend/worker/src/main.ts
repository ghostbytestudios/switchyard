import { createServer } from 'node:http';
import { createDb, createBoss, queueDepth, useBoss } from '@switchyard/db';
import { registerByokProviders } from '@switchyard/providers';
import { stopCancelListener } from './cancellation';
import { createHandlers, WORKER_QUEUES } from './handlers';

registerByokProviders();

const { db, pool } = createDb();
const port = Number(process.env.PORT ?? 8787);
const concurrency = Number(process.env.WORKER_CONCURRENCY ?? 4);

const boss = createBoss('worker');
await boss.start();
useBoss(boss);

const handlers = createHandlers(db);
await boss.work(WORKER_QUEUES.run, { localConcurrency: concurrency, pollingIntervalSeconds: 1 }, handlers.run);
await boss.work(WORKER_QUEUES.dead, { pollingIntervalSeconds: 5 }, handlers.dead);
await boss.work(WORKER_QUEUES.schedule, { pollingIntervalSeconds: 2 }, handlers.schedule);

const server = createServer(async (req, res) => {
  if (req.url === '/health') {
    const depth = await queueDepth(boss).catch(() => null);
    res.writeHead(depth ? 200 : 503, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    res.end(JSON.stringify({ ok: depth !== null, concurrency, ...(depth ?? {}) }));
    return;
  }
  res.writeHead(404).end();
});
server.listen(port, () => console.log(`worker listening on :${port}, concurrency ${concurrency}`));

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  server.close();
  await boss.stop({ graceful: true, close: true, timeout: 60_000 });
  await stopCancelListener();
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
