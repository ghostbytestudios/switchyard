# Worker speed fixes: before and after

This note shows the effect of the TypeScript worker fixes. It is step P0 and Section 2 of the rewrite plan.

## How to measure

1. Start Postgres. Run the migrations. Seed the database.
2. Set `DATABASE_URL`, `KEYVAULT_PUBLIC_KEY` and `KEYVAULT_PRIVATE_KEY`.
3. Run the benchmark:

```
npm run bench --workspace @switchyard/worker
```

The benchmark starts runs of the "Incident summary" workflow. It uses the simulated provider with a fixed seed. Each run goes through the real `processRun` path. The worker writes one `metrics` line for each run when you set `WORKER_METRICS=1`.

Set `BENCH_LATENCY` to the simulated provider latency in milliseconds, for example `BENCH_LATENCY="300,600"`. Set `BENCH_RUNS` to the number of runs.

## What the fixes change

- Fix 1: the worker writes the last events and the final run status in one transaction.
- Fix 2: the worker waits for a Postgres `NOTIFY` to cancel a run. It does not poll each second.
- Fix 3: the worker collects events for 300 ms before it writes them. The user interface reads events each 350 ms, thus the longer window does not change what the user sees.
- Fix 4: the worker reads the initial data and sets the run to "running" in one transaction.

## Results

The numbers come from the benchmark against a local Postgres 16 with the simulated provider.

### Low latency (0 to 5 ms, 40 runs)

This setting removes almost all provider wait. It shows the worker and database overhead.

| Measure | Before | After |
| --- | --- | --- |
| Postgres transactions per run | 4 | 2 |
| Run latency, p50 | 16.7 ms | 13 ms |

### Realistic latency (300 to 600 ms, 12 runs)

This setting is near a real run.

| Measure | Before | After |
| --- | --- | --- |
| Postgres transactions per run | 13.8 | 8 |
| Event flush transactions per run | 9.8 | 7 |
| Cancel-poll transactions per run-second | 1 | 0 |
| Run latency, p50 | 1962 ms | 1962 ms |
| Provider wait, share of run time | 89% | 89% |
| Peak worker memory | 138 MB | 140 MB |

## What the results show

The fixes cut the Postgres transactions per run by about 40 to 50 percent. The cancel-poll change removes one transaction for each second of each active run. A long run thus saves many more transactions than a short run.

The end-to-end run latency does not change. The reason is clear in the data: 89 percent of the run time is the wait for the model provider. The worker does almost no work on the CPU. These fixes make the database load lower. They do not make a single run much faster, because the run waits mostly on the provider.

Worker memory does not change. Lower memory is a goal for the later Rust worker, not for these fixes.
