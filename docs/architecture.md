# Architecture

```
 browser ──HTTP/SSE──▶ Next.js on Netlify ──SQL──▶ Neon Postgres ◀──SQL── worker on Render
   (canvas)             route handlers               tables + RLS            claims jobs,
                        call backend/api             jobs queue              runs the engine
                              │                                                   ▲
                              └──────── GET /health (wake) ───────────────────────┘
```

## Request path

1. **Start a run.** `POST /api/workflows/:id/runs` calls `startRun` in `backend/api`. Inside one tenant transaction it inserts the `runs` row and a `jobs` row. Nothing executes in the serverless function.
2. **Claim.** The worker loops on `claim()`, which takes the oldest ready job with `FOR UPDATE SKIP LOCKED`. Several workers can run side by side without double-processing.
3. **Execute.** `processRun` loads the workflow version, preloads any sealed provider keys, and calls `executeRun` from `backend/engine`. Events are buffered and written to `run_events` in batches; consecutive token chunks are merged.
4. **Stream.** `GET /api/runs/:id/events` is a server-sent events endpoint. It polls `run_events` by id for about 20 seconds, then ends; `EventSource` reconnects with `Last-Event-ID`, so nothing is lost and no function runs long.
5. **Pause and resume.** An approval node stops the run with status `waiting` and a snapshot (node outputs, `$state`, the time offset). `POST /api/runs/:id/approvals` records the decision and enqueues a resume job; the engine skips completed nodes and carries on.

## Engine

`backend/engine` has no database or network code, which is why its tests are fast and deterministic.

- **Graph.** `validateGraph` checks ids, edge ends, a single trigger and acyclicity. Nodes run as soon as their inputs are done, so independent branches run in parallel.
- **Routers.** A router resolves a template to a value and picks the edge whose `route` matches. Nodes reachable only through other routes are marked `skipped`.
- **Reliability.** Per-node retries with exponential backoff and jitter, per-node timeouts via `AbortSignal`, and run-wide step and token budgets.
- **Templates.** `{{ input.text }}`, `{{ nodes.<id>.output }}`, `{{ $state.<key> }}`, `{{ $vars.<key> }}`.
- **Simulated provider.** A seeded PRNG (mulberry32) per node, derived from the run seed and node id. Personas (triage, researcher, writer, reviewer) shape the text and the tool calls. Chaos settings inject retryable failures, malformed output and latency.

## Multi-tenancy

Every tenant-scoped query goes through `withTenant(db, tenantId, fn)`, which runs

```sql
set local role switchyard_app;
select set_config('app.tenant_id', $1, true);
```

`switchyard_app` does not own the tables and has no `BYPASSRLS`, so the `tenant_isolation` policies apply. If code forgets to set the tenant, `app_tenant()` is null and every policy matches no rows. See [ADR 0005](decisions/0005-rls-via-set-role.md).

Roles live in `memberships`: owner, editor, approver, viewer. `requireRole` in `backend/api/src/context.ts` checks them before writes, and every write adds an `audit_log` row.

## Model keys

Bring-your-own keys are sealed in the API with the worker's X25519 public key (HKDF-SHA256, AES-256-GCM, tenant id as associated data). Only the worker has the private key. The web tier can store a key but never read one back; the UI shows a masked suffix. A sealed key copied into another tenant's row fails to open.

## Events

All event shapes are zod-typed in `shared/src/events.ts` and replayed in the browser by a pure reducer (`frontend/src/lib/run-state.ts`). The same reducer serves the live stream and a page reload mid-run.
