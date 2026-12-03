import { performance } from 'node:perf_hooks';

export type RunTimings = {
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
};

export function newTimings(): RunTimings {
  return {
    loadMs: 0,
    engineMs: 0,
    providerMs: 0,
    flushMs: 0,
    flushCount: 0,
    statusMs: 0,
    cancelPollCount: 0,
    txCount: 0,
    eventCount: 0,
    totalMs: 0,
  };
}

export async function measure<T>(fn: () => Promise<T>): Promise<[T, number]> {
  const start = performance.now();
  const value = await fn();
  return [value, performance.now() - start];
}

export function since(start: number): number {
  return performance.now() - start;
}

export function mark(): number {
  return performance.now();
}

export function emitTimings(runId: string, timings: RunTimings): void {
  if (!process.env.WORKER_METRICS) return;
  const rssMb = Math.round((process.memoryUsage().rss / 1_048_576) * 10) / 10;
  console.log(`metrics ${JSON.stringify({ runId, ...timings, rssMb })}`);
}
