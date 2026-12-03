# Architecture

```
 browser ──HTTP/SSE──▶ Next.js on Netlify ──SQL──▶ Neon Postgres ◀──SQL── worker on Render
   (canvas)             route handlers               tables + RLS            pg-boss workers,
                        call backend/api             pgboss schema           cron pass, engine
                        send-only pg-boss                                         ▲
                              │                                                   │
                              └──────── GET /health (wake) ───────────────────────┘
```

## Request path

1. **Start a run.** `POST /api/workflows/:id/runs` calls `startRun` in `backend/api`. One tenant transaction adds the `runs` row and sends a `run.execute` job. The serverless function does not execute the run.
2. **Get the job.** The worker calls `work('run.execute')` at concurrency 4. pg-boss gives each job to one worker only.
3. **Execute.** `processRun` loads the workflow version and opens the sealed provider keys. Then it calls `executeRun` from `backend/engine`. It writes the events to `run_events` in batches and merges token chunks.
4. **Stream.** `GET /api/runs/:id/events` is a server-sent events endpoint. It reads `run_events` for approximately 20 seconds, then it stops. `EventSource` connects again with `Last-Event-ID`, so no event is lost.
5. **Pause and resume.** An approval node stops the run with the status `waiting` and a snapshot. `POST /api/runs/:id/approvals` records the decision and sends a new `run.execute` job. The engine does not run the completed nodes again.

## Queue

The queue is pg-boss in the `pgboss` schema. [ADR 0003](decisions/0003-use-pg-boss.md) gives the reasons.

| Queue | Sent by | Handler |
| --- | --- | --- |
| `run.execute` | `startRun`, `decideApproval` | Executes or resumes the run |
| `run.execute.dead` | pg-boss, after the last retry | Sets the run to `failed` |
| `workflow.schedule` | The pg-boss cron pass | Starts a run of the workflow |

- **Retries.** A `run.execute` job has 2 retries with exponential backoff. A job expires after 15 minutes. After the last retry, pg-boss moves the job to `run.execute.dead`.
- **Errors.** When a job fails, the worker writes the error to the run row. The dead-letter handler keeps this error.
- **Health.** `GET /health` on the worker shows the queued, active and failed counts of `run.execute`.
- **Shutdown.** On `SIGTERM`, the worker stops its HTTP server. Then `boss.stop` waits for the active jobs to finish.

## Scheduled workflows

A `schedule` node is an entry node, as a `trigger` node is. It has a cron expression, a time zone and the input for the run.

1. `saveVersion` and `createFromTemplate` read the graph. If the graph has a `schedule` node, they call `schedule('workflow.schedule', cron, data, { tz, key: workflowId })`. If not, they call `unschedule`. This occurs in the tenant transaction.
2. `saveVersion` checks the cron expression first. An incorrect expression gives a 400 error, and no version is saved.
3. The cron pass in the worker sends a `workflow.schedule` job at each time in the schedule.
4. The handler calls `startScheduledRun`. It starts a run with the input from the `schedule` node. The run has no user. The audit row has `via: "schedule"` in its data.

## Engine

`backend/engine` has no database code and no network code. Thus its tests are fast and give the same result each time.

- **Graph.** `validateGraph` checks the node ids and the edge ends. It checks that there is exactly one entry node, a `trigger` or a `schedule`, and that no edge goes into it. The forward edges must have no cycle. A node runs when all its inputs are done, so independent branches run in parallel.
- **Loops (reject and revise).** A loop edge starts at an approval node, on the rejected branch, and points back to an earlier node. The forward graph stays acyclic, because the loop edge is not a forward edge. When the approval is rejected and the revision count is below the approval's `maxRevisions`, the engine resets the nodes between the loop target and the approval, re-runs them, and the approval waits for a fresh decision. Each revision keeps its own approval decision, through an `iteration` on the approvals table. Past the cap, the run follows the normal rejected edge. The step budget still bounds the run. On the canvas, a drag from the approval's rejected output back to an earlier node makes a loop edge.
- **Routers.** A router gets a value from a template. It follows the edge with the `route` that matches the value. The engine marks the nodes on the other routes as `skipped`.
- **Reliability.** Each node has retries with exponential backoff and jitter, and a timeout through `AbortSignal`. Each run has a step budget and a token budget.
- **Templates.** `{{ $input.text }}`, `{{ nodes.<id>.output }}`, `{{ $state.<key> }}`, `{{ $vars.<key> }}`.
- **Simulated provider.** Each node has a seeded PRNG (mulberry32). The seed comes from the run seed and the node id. Personas (triage, researcher, writer, reviewer) give the text and the tool calls. The chaos settings add failures, incorrect output and latency.

## Sign-in

Auth.js (NextAuth) signs in users with GitHub and Google over OAuth 2. [ADR 0009](decisions/0009-oauth-sign-in.md) gives the reasons.

1. The browser opens `/login` and selects a provider. The route handler `/api/auth/[...nextauth]` starts the OAuth flow.
2. The provider returns the user. The sign-in callback finds or makes a user by the verified email. A new user gets a personal workspace with the owner role. An optional `AUTH_ALLOWED_EMAILS` list can refuse an email.
3. The session is a signed JWT cookie. `getSession` in `frontend/src/lib/server.ts` reads the session, then resolves the active workspace with the `sy_ws` cookie. Thus the session resolves to one tenant.
4. A page redirects to `/login` without a session. A route handler returns 401. The webhook endpoint uses a workspace API key, not a user session.
5. The flag `SWITCHYARD_DEMO_AUTH` keeps the demo user as a local-development fallback. The sign-in lookup and the workspace setup use the owner connection.

## Multi-tenancy

Each tenant query goes through `withTenant(db, tenantId, fn)`. This function runs:

```sql
set local role switchyard_app;
select set_config('app.tenant_id', $1, true);
```

`switchyard_app` does not own the tables and does not have `BYPASSRLS`. Thus the `tenant_isolation` policies apply. If the code does not set the tenant, `app_tenant()` is null and no row matches. See [ADR 0005](decisions/0005-rls-via-set-role.md).

The migration `infra/db/migrations/0002_rls.sql` defines these rules:

| Table | Rule for `switchyard_app` |
| --- | --- |
| Tables with `tenant_id` | Read and write only the rows of the current tenant |
| `tenants` | Read and update only the current tenant |
| `users` | Read only the users that are members of the current tenant |

The same policy method protects `pgboss.job_common` and `pgboss.schedule`. A tenant transaction can only add jobs and schedules for its own tenant.

The `memberships` table holds the roles: owner, editor, approver and viewer. `requireRole` in `backend/api/src/context.ts` checks the role before each write. Each write adds an `audit_log` row.

## Model keys

The API seals bring-your-own keys with the public X25519 key of the worker (HKDF-SHA256, AES-256-GCM, tenant id as associated data). Only the worker has the private key. The web tier can store a key, but it cannot read the key. The UI shows only the last characters. A sealed key in a row of a different tenant does not open.

A `provider_keys` row has an optional `model` and an optional `base_url`. The agent node's `model` field holds the key id. The worker opens the key and builds an adapter from `@switchyard/providers`. The adapter uses the key's `model`, or a default model for the provider. [ADR 0010](decisions/0010-real-provider-adapters.md) gives the reasons.

The adapters are Anthropic and OpenAI. They live in `@switchyard/providers`, not the engine, so the engine keeps no network code. The worker calls `registerByokProviders` at start, which writes the adapters into the engine registry. The OpenAI adapter uses `base_url` to reach a local OpenAI-compatible server. Each adapter raises a retryable error on HTTP 429, 529 and 5xx.

## Events

`shared/src/events.ts` defines all event shapes with zod. A pure reducer in the browser (`frontend/src/lib/run-state.ts`) applies the events. The same reducer applies the live stream and the events after a page reload.
