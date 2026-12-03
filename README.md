# Switchyard

A multi-tenant builder for multi-agent workflows. Draw a graph of agents, tools, routers and approval steps, run it, and watch every step stream in on a canvas and a timeline.

It runs without any AI API. A deterministic **simulated model provider** plays each agent's part, so a demo costs nothing and the same seed always replays the same run. Fault injection (failure rate, bad output, latency) shows retries, timeouts and budgets doing their job. Teams that want real models can bring their own key; keys are sealed in the browser-facing API and opened only by the worker.

## What it does

- **Workflow canvas** with trigger, agent, tool, router, approval, output and sticky-note nodes. The graph is validated as a DAG before every run.
- **Live runs** over server-sent events: node states, streamed tokens, tool calls, retries and a per-node timeline aligned to the graph.
- **Human approval**: a run pauses at an approval node, saves a snapshot, and resumes when someone with the Approver role decides.
- **Workspaces** with owner, editor, approver and viewer roles. Tenant isolation is enforced by Postgres row-level security, not by `where` clauses.
- **Flow state and variables**: agents write to `$state`, templates read `{{ $vars.company_name }}` and `{{ nodes.triage.output }}`.
- **Templates gallery, JSON export, and a webhook trigger** authenticated with a workspace API key.
- **Fault injection and seeds** for reproducible chaos.

## Repository layout

| Folder | What lives there |
| --- | --- |
| `frontend/` | Next.js app: pages, route handlers (the thin API), React Flow canvas |
| `backend/engine/` | Graph executor, simulated provider, templates, tool fixtures. No I/O. |
| `backend/api/` | Use cases called by route handlers: workflows, runs, approvals, keys, audit |
| `backend/db/` | Drizzle schema, tenant transactions, Postgres job queue, migrate and seed |
| `backend/keyvault/` | Sealed-box encryption for bring-your-own model keys |
| `backend/worker/` | Long-running process that claims jobs and executes runs |
| `shared/` | Zod schemas and event types used by both sides |
| `infra/` | SQL migrations, Docker Compose for local Postgres, Render blueprint |
| `docs/` | Architecture, deployment, design and decision records |

## Run it locally

Needs Node 22 or later and Docker.

```bash
npm install
```

```bash
cp .env.example .env && npm run keys:generate
```

Paste the two printed keys into `.env`, then:

```bash
npm run db:up && npm run db:migrate && npm run db:seed
```

Start the worker and the web app in two terminals:

```bash
npm run dev:worker
```

```bash
npm run dev
```

Open http://localhost:3000, pick **Support ticket triage** and press **Run workflow**. The run pauses at **Lead approves reply**; approve it to finish.

## Tests

```bash
npm run typecheck && npm test
```

Engine and keyvault tests are pure. The worker's integration tests run against the local Postgres (row-level security, roles, a full run with approval and resume, sealed keys, the webhook) and skip when `DATABASE_URL` is unset.

## Free hosting

Netlify (web and API), Render free web service (worker), Neon (Postgres). See [docs/deployment.md](docs/deployment.md).

## More

- [Architecture](docs/architecture.md)
- [Design direction](docs/design.md)
- [What we took from Flowise](docs/flowise-inspiration.md)
- [Decision records](docs/decisions/)

## Not built yet

- Real sign-in. A demo cookie picks the workspace ([ADR 0004](docs/decisions/0004-demo-auth.md)).
- Real provider adapters. The registry is in place and empty; runs use the simulated provider.
- Editing nodes on the canvas. Graphs come from templates or `PUT /api/workflows/:id`; dragged positions are not saved yet.
- Loops (reject and revise). Graphs must be acyclic.
- Runs, Model keys, Members and Audit log screens. The API behind them exists.
