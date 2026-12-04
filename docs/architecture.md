# Architecture

```
 browser ──HTTP/SSE──▶ Next.js on Netlify ──SQL──▶ Neon Postgres ◀──SQL── Rust worker on Render
   (canvas)             route handlers               tables + RLS            claims jobs, runs
                        call backend/api             jobs + schedules        the engine, cron pass
                        insert job rows                                           ▲
                              │                                                   │
                              └──────── GET /health (wake) ───────────────────────┘
```

## Request path

1. **Start a run.** `POST /api/workflows/:id/runs` calls `startRun` in `backend/api`. One tenant transaction adds the `runs` row and inserts a `run.execute` job into the `jobs` table. The serverless function does not execute the run.
2. **Get the job.** The Rust worker claims `run.execute` jobs with `for update skip locked`, at concurrency 4. Each job goes to one worker only.
3. **Execute.** The worker loads the workflow version and opens the sealed provider keys with the Rust key vault. Then it runs the Rust engine. It writes the events to `run_events` in batches and merges token chunks.
4. **Stream.** `GET /api/runs/:id/events` is a server-sent events endpoint. It reads `run_events` for approximately 20 seconds, then it stops. `EventSource` connects again with `Last-Event-ID`, so no event is lost.
5. **Pause and resume.** An approval node stops the run with the status `waiting` and a snapshot. `POST /api/runs/:id/approvals` records the decision and sends a new `run.execute` job. The engine does not run the completed nodes again.

## Queue

The queue is native in Postgres. The `jobs` table holds the `run.execute` jobs. [ADR 0012](decisions/0012-native-postgres-queue.md) gives the reasons and replaces [ADR 0003](decisions/0003-use-pg-boss.md).

| Part | Written by | Read by |
| --- | --- | --- |
| A `run.execute` row in `jobs` | `startRun`, `decideApproval`, the cron pass | The worker, which executes or resumes the run |
| The `workflow_schedules` table | `saveVersion`, `createFromTemplate` | The worker cron pass |

- **Claim.** The worker claims queued jobs whose `run_at` is due with `for update skip locked`, and sets them to `running` with a lock time. Each job goes to one worker only.
- **Retries.** A `run.execute` job has 2 retries with exponential backoff. After the last retry, the worker marks the job `dead` and sets the run to `failed`.
- **Expiry.** A job that stays `running` for more than 15 minutes returns to `queued`. Thus a stopped worker does not hold a job.
- **Errors.** When a job fails, the worker writes the error to the run row.
- **Health.** `GET /health` on the worker shows the queued, active and dead counts of `run.execute`.
- **Shutdown.** On `SIGTERM`, the worker stops its loop and waits for the active jobs to finish.
- **Isolation.** The `jobs` and `workflow_schedules` tables have row-level security, like the other tenant tables. The web tier, as `switchyard_app`, can only insert a job or change a schedule for its own tenant. The worker connects as the owner role, so it reads jobs across tenants.

## Scheduled workflows

A `schedule` node is an entry node, as a `trigger` node is. It has a cron expression, a time zone and the input for the run.

1. `saveVersion` and `createFromTemplate` read the graph. If the graph has a `schedule` node, they upsert a `workflow_schedules` row in the tenant transaction. If not, they delete the row.
2. `saveVersion` checks the cron expression first with `cron-parser`. An incorrect expression gives a 400 error, and no version is saved.
3. The worker cron pass runs every 15 seconds. For each schedule it computes the next run time from the cron and the time zone. When that time is due, it starts a run.
4. The worker starts a run with the input from the `schedule` node. The run has no user. The audit row has `via: "schedule"` in its data. On a restart, the worker fires one run for the last missed time, not one for each missed time.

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

The same policy method protects `jobs` and `workflow_schedules`. A tenant transaction can only add a job or change a schedule for its own tenant.

The `memberships` table holds the roles: owner, editor, approver and viewer. `requireRole` in `backend/api/src/context.ts` checks the role before each write. Each write adds an `audit_log` row.

## Model keys

The API seals bring-your-own keys with the public X25519 key of the worker (HKDF-SHA256, AES-256-GCM, tenant id as associated data). Only the worker has the private key. The web tier can store a key, but it cannot read the key. The UI shows only the last characters. A sealed key in a row of a different tenant does not open.

A `provider_keys` row has a `provider`, an optional `model` and an optional `base_url`. The agent node's `model` field holds the key id. The worker opens the key with the Rust key vault and builds a Rust adapter. [ADR 0010](decisions/0010-real-provider-adapters.md) and [ADR 0013](decisions/0013-open-model-providers.md) give the reasons.

The worker has three adapters: Anthropic, Google Gemini and OpenAI. They live in the worker, not the engine, so the engine keeps no network code. Before a run, the worker builds an adapter for each non-simulated model the graph uses, which includes the fallback models, and passes the set to the engine. An agent node with the model `simulated` uses the deterministic provider in the engine. Each adapter raises a retryable error on HTTP 429, 529 and 5xx.

`shared/src/model-providers.ts` is the provider catalog. Each entry has an id, a wire format and, for an OpenAI-compatible provider, a base URL. The web tier writes the id and the base URL into the `provider_keys` row. The worker uses the OpenAI adapter for each provider id that is not `anthropic` or `gemini`. Thus a new OpenAI-compatible provider needs one catalog entry and no change to the worker.

The worker removes the opened keys of a run from each run event before it writes the event.

## Agent control

An agent node has these optional settings. A graph without them runs as before.

| Setting | Effect |
| --- | --- |
| `modelName` | Replaces the model of the key for this node. |
| `temperature` | Goes to the provider. Anthropic gets a maximum of 1. |
| `maxOutputTokens` | Goes to the provider as its output token limit. |
| `maxTurns` | The maximum number of model calls in one attempt. The default is 4. |
| `outputSchema` | A JSON Schema. The engine adds it to the instructions, parses the reply as JSON and checks it. A reply that does not match starts a retry. |
| `fallbacks` | A list of a maximum of 3 models. If a model call fails, the next model gets the request in the same attempt. The engine emits a `node.fallback` event. |

The schema check supports `type`, `enum`, `required`, `properties`, `additionalProperties: false`, `items`, `minimum` and `maximum`. The engine ignores other keywords. The OpenAI adapter also sends the schema as a `response_format`. If a compatible server refuses `response_format` or `stream_options`, the adapter sends the request again without that field.

The adapters send a tool name with only letters, digits, `_` and `-`, because OpenAI and Anthropic refuse a dot. The adapter maps the tool call back to the real name.

## Events

`shared/src/events.ts` defines all event shapes with zod. A pure reducer in the browser (`frontend/src/lib/run-state.ts`) applies the events. The same reducer applies the live stream and the events after a page reload.
