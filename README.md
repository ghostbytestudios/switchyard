# Switchyard

Switchyard is a multi-tenant builder for multi-agent workflows. You draw a graph of agents, tools, routers and approval steps. Then you run it, and each step shows on a canvas and a timeline as it occurs.

Switchyard does not need an AI API. A deterministic **simulated model provider** does the work of each agent. Thus a demo costs nothing, and the same seed always gives the same run. Fault injection (failure rate, incorrect output, latency) shows how retries, timeouts and budgets work. A team can also use real models with its own key. The browser-facing API seals each key, and only the worker can open it. The real adapters are Anthropic, Google Gemini and OpenAI. The OpenAI adapter also reaches each OpenAI-compatible provider, for example OpenRouter, Groq, Mistral or a local server.

## Functions

- **Workflow canvas** with trigger, schedule, agent, tool, router, approval, output and sticky-note nodes. The API validates the graph as a DAG before each run.
- **Live runs** over server-sent events: node states, streamed tokens, tool calls, retries and a timeline for each node.
- **Scheduled workflows.** A schedule node starts a run from a cron expression in a time zone.
- **Human approval.** A run stops at an approval node and saves a snapshot. It continues when a person with the Approver role makes a decision.
- **Reject and revise.** A loop edge from an approval node, on the rejected branch, sends the work back to an earlier node. The node runs again and the approval waits for a fresh decision, up to a revision cap. You draw the loop edge on the canvas from the rejected output back to the earlier node.
- **Sign in** with GitHub or Google through OAuth 2. A new user gets a personal workspace. A demo fallback keeps local development simple.
- **Workspaces** with the owner, editor, approver and viewer roles. Postgres row-level security keeps the tenants apart. The code does not depend on `where` clauses for this.
- **Flow state and variables.** Agents write to `$state`. Templates read `{{ $vars.company_name }}` and `{{ nodes.triage.output }}`.
- **Templates gallery, JSON export and a webhook trigger.** The webhook uses a workspace API key.
- **A durable queue** with retries, a dead-letter queue and schedules. The queue is native in Postgres. The Rust worker drives it.
- **Fault injection and seeds** that you can repeat.
- **Real models with your own key.** Anthropic, Google Gemini and OpenAI adapters. The OpenAI adapter also reaches OpenRouter, Groq, Mistral, Together AI, DeepSeek, xAI, Ollama and a custom base URL. Select the key on the agent node, and set a model name there if necessary.
- **Connectors.** A connection holds a sealed secret for one API host. An HTTP request node calls an API. A custom tool lets an agent call your API. An MCP server gives its tools to agents and tool nodes. See the **Connectors** page.
- **Agent control.** An agent node has a temperature, an output token limit, a tool turn limit, a JSON Schema for its output and a list of fallback models.

## Repository layout

| Folder | Contents |
| --- | --- |
| `frontend/` | Next.js app: pages, route handlers (the thin API), React Flow canvas |
| `backend/engine/` | Graph executor, simulated provider, templates, tool fixtures. No I/O. |
| `backend/api/` | Use cases for the route handlers: workflows, runs, approvals, keys, audit |
| `backend/db/` | Drizzle schema, tenant transactions, the Postgres job queue, migrate and seed |
| `backend/engine-rs/` | Rust port of the engine. The worker runs it. |
| `backend/keyvault/` | Sealed-box encryption for model keys that teams supply |
| `backend/keyvault-rs/` | Rust port of the key vault. The worker opens sealed keys with it. |
| `backend/providers/` | Reference model adapters (Anthropic, OpenAI) in TypeScript. The adapters that run are in `backend/worker-rs/src/providers`. |
| `backend/worker-rs/` | Long-running Rust service: polls the queue, runs the engine, starts scheduled runs |
| `backend/integration/` | Integration tests for the API, the queue and row-level security against Postgres |
| `shared/` | Zod schemas and event types for the frontend and the backend |
| `e2e/` | Browser tests with Playwright against the web app, the worker and Postgres |
| `infra/` | SQL migrations, Docker Compose for local Postgres, Render blueprint |
| `docs/` | Architecture, deployment, design and decision records |

## Run it on your computer

You must have Node 22.12 or later, Docker, and the Rust toolchain (`rustup`).

```bash
npm install
```

```bash
cp .env.example .env && npm run keys:generate
```

Put the two keys from the output into `.env`. Then run:

```bash
npm run db:up && npm run db:migrate && npm run db:seed
```

`db:migrate` applies the SQL migrations. The migrations make the job queue and the schedules table.

Start the worker and the web app in two terminals. The worker reads `DATABASE_URL` and `KEYVAULT_PRIVATE_KEY` from the environment, so load `.env` first:

```bash
env $(grep -v '^#' .env | xargs) cargo run --manifest-path backend/worker-rs/Cargo.toml
```

```bash
npm run dev
```

1. Open http://localhost:3000.
2. Select **Support ticket triage**.
3. Click **Run workflow**. The run stops at **Lead approves reply**.
4. Click **Reject**. The writer revises the draft, and the run stops for approval again.
5. Click **Approve**. The run finishes.

To see a scheduled workflow, click **Use template** on **Daily incident digest**. The schedule node shows "Weekdays at 09:00, UTC". The worker starts each run.

## Tests

```bash
npm run typecheck && npm test
```

The engine tests and the keyvault tests do not use a database. The integration tests in `backend/integration/` use the local Postgres. They test row-level security, roles, the queue contract, sealed keys, the webhook and schedule sync. They do not run when `DATABASE_URL` is not set.

The Rust crates have their own tests. Run them with `cargo test` in each crate. The worker tests use the local Postgres (a full run with approval and resume, cancellation, scheduled runs and the dead-letter queue). Run them one at a time:

```bash
DATABASE_URL=... cargo test --manifest-path backend/worker-rs/Cargo.toml -- --test-threads=1
```

### Browser tests

The browser tests in `e2e/` use Playwright. They open the demo, run the triage workflow through a rejection and an approval, and save a new version of a workflow. They use the local Postgres, the worker and the web app.

```bash
npx playwright install chromium
```

```bash
npm run build && npm run e2e
```

Playwright starts the worker and the web app if they do not run. The tests need `DATABASE_URL` and the key vault keys in `.env` or in the environment.

## Free hosting

Netlify (web and API), Render free web service (worker), Neon (Postgres). See [docs/deployment.md](docs/deployment.md).

## More information

- [Architecture](docs/architecture.md)
- [Design direction](docs/design.md)
- [What we took from Flowise](docs/flowise-inspiration.md)
- [Decision records](docs/decisions/)

## Sign in

Switchyard signs in users with Auth.js and OAuth. See [ADR 0009](docs/decisions/0009-oauth-sign-in.md).

- **Production.** Set `AUTH_SECRET`. Then set `AUTH_GITHUB_ID` and `AUTH_GITHUB_SECRET`, or `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET`, or both. The sign-in page shows a button for each provider you set. A new user gets a personal workspace with the owner role. Set `AUTH_ALLOWED_EMAILS` to a comma list to limit who can sign in.
- **Local development.** The example environment sets `SWITCHYARD_DEMO_AUTH=1`. The app then acts as `DEMO_USER_EMAIL` and the sign-in page shows a demo button. You do not need provider keys for the demo. OAuth is for user sign-in only. It is separate from the bring-your-own-key for AI providers.

## Not built yet

The roadmap items are built. The canvas, the engine, real model keys and reject-and-revise loops all work.
