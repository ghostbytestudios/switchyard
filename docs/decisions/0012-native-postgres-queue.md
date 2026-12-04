# 0012. Native Postgres queue in the Rust worker

**Status:** accepted. This record replaces [ADR 0003](0003-use-pg-boss.md).

## Context

The worker moved to Rust, together with the engine and the key vault. The worker is the last part of the Rust plan. pg-boss is a Node library, so a Rust worker cannot use it. [ADR 0003](0003-use-pg-boss.md) chose pg-boss for retries, a dead-letter queue and a cron source. The Rust worker must give the same guarantees without a Node queue.

The web tier stays on Netlify functions in TypeScript. A function must not run queue maintenance or migrations. A run row and its job must still be written in the same transaction.

## Decision

The queue is native in Postgres. Two tables hold it:

- `jobs` — one row for each `run.execute` job, with `tenant_id`, `payload` (the run id), `status` (`queued`, `running`, `done`, `dead`), `run_at`, `attempts`, `locked_at` and `last_error`.
- `workflow_schedules` — one row for each workflow that has a `schedule` node, with the cron expression, the time zone and the next run time.

Migration `0003_native_queue.sql` makes both tables, with row-level security like the other tenant tables.

**The web tier** inserts a `run.execute` row with `enqueueRun`, and upserts or deletes a `workflow_schedules` row with `syncSchedule`, in the tenant transaction. It validates a cron expression with `cron-parser` before it saves a version. As `switchyard_app`, it can only touch rows for its own tenant, and it can only insert a job with the name `run.execute`.

**The Rust worker** connects as the owner role. It claims due `jobs` rows with `for update skip locked`, at concurrency 4. On success it deletes the job. On failure it retries with exponential backoff, up to 2 retries; after that it marks the job `dead` and sets the run to `failed`. A job that stays `running` for more than 15 minutes returns to `queued`, so a stopped worker does not hold a job. A cron pass every 15 seconds computes the next run time for each schedule, from the cron and the time zone, and starts a run when that time is due.

The worker uses the Rust engine and the Rust key vault. It opens each sealed provider key and builds a Rust adapter for each real model the run needs. An agent node with the model `simulated` uses the deterministic provider in the engine.

## Consequences

- The whole worker path is one Rust service, ready for Render. No Node runtime is needed to run workflows.
- A run row and its job are still written together. The same is true for a workflow version and its schedule.
- Retries, expiry, the dead-letter state and the cron pass are our own code, about 200 lines. We no longer depend on a queue library.
- A tenant transaction cannot add a job or a schedule for a different tenant. The row-level security tests prove this.
- The cron dialect is the standard five-field Unix form, with `0` or `7` for Sunday. The worker evaluates it, and the web tier validates it with `cron-parser`, so the two agree.
- Schedules start runs only while a worker runs. A worker that starts again starts one run for the last missed time of each schedule.
