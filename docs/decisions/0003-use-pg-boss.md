# 0003. Use pg-boss

**Status:** superseded by [ADR 0012](0012-native-postgres-queue.md). The worker is now a Rust service, and pg-boss is Node-only, so the queue returned to a native Postgres design.

## Context

The first queue was a `jobs` table with less than 100 lines of code. It did not have schedules, dead letters, priorities or throttles. Scheduled workflows need a cron source that is reliable when more than one worker runs.

The web tier runs on Netlify functions. A function has a short life. It must not run queue maintenance or migrations.

A run row and its job must be written in the same transaction. If not, a run can exist without a job, or a job without a run.

## Decision

We use pg-boss 12 in Postgres. The `pgboss` schema holds the jobs. There are three queues:

| Queue | Data | Settings |
| --- | --- | --- |
| `run.execute` | `{ tenantId, runId }` | 2 retries with backoff, 15 minute expiry, dead letter to `run.execute.dead` |
| `run.execute.dead` | `{ tenantId, runId }` | The worker sets the run to `failed` |
| `workflow.schedule` | `{ tenantId, workflowId }` | One schedule for each workflow, with the workflow id as the key |

Each process uses pg-boss in one of three roles (`backend/db/src/queue.ts`):

- **Migrator.** `npm run db:migrate` installs the pg-boss schema, then creates or updates the queues, then applies the SQL files.
- **Worker.** The worker does supervision and the cron pass. It works `run.execute` at concurrency 4.
- **Sender.** The web tier only sends jobs. It does no supervision, no scheduling and no migration. Each function instance keeps one sender.

`startRun` and `decideApproval` send the job in the tenant transaction. They use the `db` option of `send` with `fromDrizzle`. Saving a workflow version calls `schedule` or `unschedule` in the same transaction.

The tenant transaction runs as `switchyard_app`. Migration `0003_pgboss.sql` gives this role the minimum access:

- `usage` on the `pgboss` schema and `select` on `pgboss.queue`.
- `insert` and `select (id)` on `pgboss.job_common`, with a row-level security policy. The role can only add `run.execute` jobs for its own tenant.
- `select`, `insert`, `update` and `delete` on `pgboss.schedule`, with a row-level security policy. The role can only see and change `workflow.schedule` rows for its own tenant.

pg-boss connects as the owner role. The owner role is not subject to these policies.

## Consequences

- A run row and its job are always written together. The same is true for a workflow version and its schedule.
- Retries, expiry, dead letters and schedules come from a maintained library. We do not keep this code.
- A tenant transaction cannot add a job or a schedule for a different tenant.
- The policies are on tables that pg-boss owns. After a pg-boss upgrade, run the migrations and the integration tests. The tests show if a policy is gone.
- Schedules send jobs only while a worker runs. The schedules use `missed: 'once'`. A worker that starts again sends one job for the last missed time, not one job for each missed time.
