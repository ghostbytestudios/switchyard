import { performance } from 'node:perf_hooks';
import { createDb, stopBoss } from '@switchyard/db';
import { ctxFor, listWorkflows, sessionFor, startRun } from '@switchyard/api';
import { processRun } from '../src/runner';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set.');

const { db, pool } = createDb(url);

const count = Number(process.env.BENCH_RUNS ?? 40);
const warmups = Number(process.env.BENCH_WARMUP ?? 3);
const seed = Number(process.env.BENCH_SEED ?? 4812);
const [minLatency, maxLatency] = (process.env.BENCH_LATENCY ?? '0,5').split(',').map(Number);

const session = await sessionFor(db, 'demo@switchyard.dev', 'acme');
const acme = ctxFor(db, session);
const workflow = (await listWorkflows(acme)).find((w) => w.name === 'Incident summary');
if (!workflow) throw new Error('Incident summary workflow not found. Run db:seed first.');

type Metric = {
  loadMs: number;
  engineMs: number;
  providerMs: number;
  flushMs: number;
  flushCount: number;
  statusMs: number;
  cancelPollCount: number;
  txCount: number;
  eventCount: number;
  totalMs: number;
  rssMb: number;
};

const metrics: Metric[] = [];
const originalLog = console.log.bind(console);
console.log = (...args: unknown[]) => {
  const line = typeof args[0] === 'string' ? args[0] : '';
  if (line.startsWith('metrics ')) metrics.push(JSON.parse(line.slice('metrics '.length)) as Metric);
  else originalLog(...args);
};
process.env.WORKER_METRICS = '1';

const chaos = { failureRate: 0, malformedRate: 0, latencyMs: [minLatency, maxLatency] as [number, number] };

async function fire(text: string) {
  const run = await startRun(acme, workflow!.id, { input: { text }, seed, chaos });
  const start = performance.now();
  await processRun(db, acme.tenantId, run.id);
  return performance.now() - start;
}

for (let i = 0; i < warmups; i++) await fire(`warmup ${i}`);
metrics.length = 0;

const latencies: number[] = [];
for (let i = 0; i < count; i++) {
  latencies.push(await fire(`incident ${i}: api latency spike with repeated 502 errors`));
}

console.log = originalLog;

const sorted = [...latencies].sort((a, b) => a - b);
const percentile = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
const round = (n: number) => Math.round(n * 10) / 10;
const field = (key: keyof Metric) => mean(metrics.map((m) => m[key]));

const report = {
  runs: count,
  latencyMs: [minLatency, maxLatency],
  seed,
  latency: { p50: round(percentile(50)), p95: round(percentile(95)), max: round(sorted.at(-1) ?? 0) },
  avgTransactionsPerRun: round(field('txCount')),
  avgFlushes: round(field('flushCount')),
  avgCancelPolls: round(field('cancelPollCount')),
  avgEvents: round(field('eventCount')),
  avgLoadMs: round(field('loadMs')),
  avgStatusMs: round(field('statusMs')),
  avgFlushMs: round(field('flushMs')),
  avgEngineMs: round(field('engineMs')),
  avgProviderMs: round(field('providerMs')),
  avgTotalMs: round(field('totalMs')),
  peakRssMb: round(Math.max(...metrics.map((m) => m.rssMb))),
};

originalLog(JSON.stringify(report, null, 2));

await stopBoss();
await pool.end();
process.exit(0);
