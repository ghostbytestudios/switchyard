# Switchyard

Switchyard is a multi-tenant builder for multi-agent workflows. You draw a graph of agents, tools, routers and approval steps. Then you run it, and each step shows on a canvas and a timeline as it occurs.

The demo does not need an AI API. In the demo workspace, a deterministic **simulated model provider** does the work of each agent. Thus a demo costs nothing, and the same seed always gives the same run. Fault injection (failure rate, incorrect output, latency) shows how retries, timeouts and budgets work.

A team uses real models with its own key in its own workspace. The browser-facing API seals each key, and only the worker can open it. The demo functions are not available outside the demo workspace. See [Demo and user workspaces](#demo-and-user-workspaces).

## Contents

- [Functions](#functions)
- [Architecture](#architecture)
- [Repository layout](#repository-layout)
- [Setup on your computer](#setup-on-your-computer)
- [Environment variables](#environment-variables)
- [Sign-in](#sign-in)
- [Demo and user workspaces](#demo-and-user-workspaces)
- [Model providers](#model-providers)
- [Tests](#tests)
- [Pipeline](#pipeline)
- [Hosting](#hosting)
- [Self-hosting and on-premises](#self-hosting-and-on-premises)
- [More information](#more-information)
- [License](#license)

## Functions

- **Workflow canvas** with trigger, schedule, agent, tool, HTTP request, code, router, model router, for-each, loop, sub-workflow, approval, output and sticky-note nodes. The API validates the graph before each run.
- **Live runs** over server-sent events: node states, streamed tokens, tool calls, retries and a timeline for each node.
- **Scheduled workflows.** A schedule node starts a run from a cron expression in a time zone.
- **Human approval.** A run stops at an approval node and saves a snapshot. It continues when a person with the Approver role makes a decision.
- **Reject and revise.** A loop edge from an approval node, on the rejected branch, sends the work back to an earlier node. The node runs again and the approval waits for a fresh decision, up to a revision cap.
- **Sign-in** with GitHub, with Google, with a code that the user gets by email, with a local account and a password, or with your OpenID Connect identity provider. A new user gets a personal workspace.
- **Demo** at `/demo`. A visitor opens a shared demo workspace and does not need an account. The demo functions stay in the demo workspace.
- **Workspaces** with the owner, editor, approver and viewer roles. Postgres row-level security keeps the tenants apart. The code does not depend on `where` clauses for this.
- **Flow state and variables.** Agents write to `$state`. Templates read `{{ $vars.company_name }}` and `{{ nodes.triage.output }}`.
- **Workflows from an empty canvas.** You can also import a workflow from a JSON export, and duplicate, rename and delete a workflow.
- **A version history.** Each save makes a new version. You can put an old version on the canvas and save it again to restore it.
- **A node palette** with search and categories. You drag a node to the canvas or click it. The builder has undo, redo, duplicate, copy and paste.
- **Import from n8n.** The import converts the nodes that have an equivalent and lists the nodes that do not. See [Import from n8n](docs/n8n-import.md).
- **JSON export.**
- **Templates gallery** in the demo workspace.
- **A REST API and clients.** Other software starts a run with a workspace API key, waits for the result, reads the events and answers an approval. A signed webhook starts a run from a service that signs its requests, for example GitHub or Stripe. The reference is at `/docs/api`, and there are clients for TypeScript and Python. See [API](docs/api.md).
- **A durable queue** with retries, a dead-letter queue and schedules. The queue is native in Postgres. The Rust worker drives it.
- **Fault injection and seeds** that you can repeat, in the demo workspace.
- **Real models with your own key.** Eleven provider entries, a model picker on the agent node and fallback models. See [Model providers](#model-providers).
- **Connectors.** A connection holds a sealed secret for one API host. An HTTP request node calls an API. A custom tool lets an agent call your API. An MCP server gives its tools to agents and tool nodes. See the **Connectors** page.
- **Routing and control flow.** A router tests conditions with text, number, empty-value and regular expression operators. A model router lets a model select the route. A for-each node and a loop node repeat a group of nodes. An error branch continues the run after a node fails. A sub-workflow node runs a different workflow as one step, also one time for each item of a list with a limit on parallel runs. See [Routing and control flow](docs/architecture.md#routing-and-control-flow).
- **Custom code.** A code node runs your Python, JavaScript or TypeScript with pip and npm packages, for example LangChain. An agent can call a code node as a tool. The code runs in the code runner, which is a container that you host. The hosted app does not have a code runner. See [Custom code](docs/architecture.md#custom-code).
- **Agent control.** An agent node has a temperature, an output token limit, a tool turn limit, a JSON Schema for its output and a list of fallback models.
- **Privacy policy and terms of service** pages at `/privacy` and `/terms`. The sign-in page and the demo page link to them.
- **A responsive layout** that you can use on a phone.

## Architecture

Switchyard has three parts:

| Part | Technology | Function |
| --- | --- | --- |
| Web and API | Next.js | Shows the pages and the canvas. The route handlers are a thin API. The web tier seals model keys with the public key. |
| Worker | Rust service | Polls the queue, runs the engine, calls the model providers and starts the scheduled runs. Only the worker has the private key. |
| Database | Postgres | Holds the workspaces, the workflows, the runs, the job queue and the schedules. Row-level security isolates each workspace. |

The engine, the worker and the key vault that run in production are Rust crates. The TypeScript engine in `backend/engine/` is the reference for the first node types. Test vectors compare the two engines for those node types. The control-flow nodes run only in the Rust engine.

For the full description, see [docs/architecture.md](docs/architecture.md).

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
| `backend/runner-rs/` | Rust service that runs the code of code nodes in the self-host package |
| `backend/integration/` | Integration tests for the API, the queue and row-level security against Postgres |
| `shared/` | Zod schemas, event types and the model provider catalog for the frontend and the backend |
| `sdk/` | Clients for the REST API: `sdk/typescript` and `sdk/python` |
| `e2e/` | Browser tests with Playwright against the web app, the worker and Postgres |
| `infra/` | SQL migrations, Docker Compose for local Postgres, Render blueprint, the self-host package in `infra/selfhost/` |
| `.github/` | The CI, merge and deploy workflows, the pipeline configuration and the pipeline scripts |
| `docs/` | Architecture, deployment and design |

## Setup on your computer

You must have Node 22.12 or later, Docker, and the Rust toolchain (`rustup`).

1. Install the packages:

   ```bash
   npm install
   ```

2. Make the environment file and a key pair:

   ```bash
   cp .env.example .env && npm run keys:generate
   ```

3. Put the two keys from the output into `.env` as `KEYVAULT_PUBLIC_KEY` and `KEYVAULT_PRIVATE_KEY`.

4. Make a secret for `AUTH_SECRET` and put it into `.env`:

   ```bash
   openssl rand -base64 32
   ```

5. Start Postgres, apply the migrations and add the demo data:

   ```bash
   npm run db:up && npm run db:migrate && npm run db:seed
   ```

   `db:migrate` applies the SQL migrations in `infra/db/migrations/`. The migrations make the job queue, the schedules table and the other tables.

6. Start the worker in one terminal. The worker reads its variables from the environment, so load `.env` first:

   ```bash
   env $(grep -v '^#' .env | xargs) cargo run --manifest-path backend/worker-rs/Cargo.toml
   ```

7. Start the web app in a second terminal:

   ```bash
   npm run dev
   ```

### Code nodes on your computer

Code nodes need the code runner. This step is optional. Set `CODE_RUNNER_URL=http://localhost:8788` and a `CODE_RUNNER_TOKEN` of 16 characters or more in `.env`. Then start the code runner in a third terminal, and start the worker and the web app again:

```bash
env $(grep -v '^#' .env | xargs) RUNNER_WORK_DIR=/tmp/switchyard-runner/work RUNNER_CACHE_DIR=/tmp/switchyard-runner/cache cargo run --manifest-path backend/runner-rs/Cargo.toml
```

Use this only for development. The code runner on your computer runs the code as your user, with no container. The self-host package runs the code in a container. Code nodes are not available in the demo workspace, so sign in with an account.

### Do a first run

1. Open http://localhost:3000/demo and click **Enter the demo**.
2. Select **Support ticket triage**.
3. Click **Run workflow**. The run stops at **Lead approves reply**.
4. Click **Reject**. The writer revises the draft, and the run stops for approval again.
5. Click **Approve**. The run finishes.

To see a scheduled workflow, click **Use template** on **Daily incident digest**. The schedule node shows "Weekdays at 09:00, UTC". The worker starts each run.

## Environment variables

`.env.example` has the variables for local development. Do not commit `.env`. For the values and the hosted setup, see [docs/deployment.md](docs/deployment.md).

### Application

| Variable | Used by | Necessary | Purpose |
| --- | --- | --- | --- |
| `DATABASE_URL` | Web, worker | Yes | The Postgres connection string |
| `KEYVAULT_PUBLIC_KEY` | Web | Yes | Seals the model keys |
| `KEYVAULT_PRIVATE_KEY` | Worker | Yes | Opens the sealed model keys |
| `WORKER_URL` | Web | Yes | The address of the worker |
| `AUTH_SECRET` | Web | Yes | The secret for Auth.js sessions |
| `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET` | Web | No | Sign-in with GitHub |
| `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET` | Web | No | Sign-in with Google |
| `AUTH_RESEND_KEY` | Web | No | Sign-in with an email code through Resend |
| `EMAIL_FROM` | Web | No | The from address of the sign-in email |
| `AUTH_ALLOWED_EMAILS` | Web | No | A list of the emails that can sign in |
| `AUTH_LOCAL`, `AUTH_LOCAL_SIGNUP` | Web | No | Sign-in with a local account and a password |
| `AUTH_OIDC_ISSUER`, `AUTH_OIDC_ID`, `AUTH_OIDC_SECRET`, `AUTH_OIDC_NAME` | Web | No | Sign-in with an OpenID Connect identity provider |
| `SWITCHYARD_DEMO_AUTH` | Web | No | Makes the demo available at `/demo` |
| `DEMO_USER_EMAIL` | Web | No | The user of the demo workspace |
| `SWITCHYARD_DEMO_EXTERNAL` | Web, worker | No | Lets the demo workspace use the connectors. For local development only. |
| `CODE_RUNNER_URL` | Web, worker | No | The address of the code runner. Code nodes are available only when it is set. |
| `CODE_RUNNER_TOKEN` | Worker, code runner | No | The token that the worker sends to the code runner. At least 16 characters. |
| `SWITCHYARD_ALLOW_PRIVATE_HOSTS` | Worker | No | Lets the worker call private addresses, for example a local model server |
| `DATABASE_POOL_MAX` | Web | No | The maximum number of database connections |
| `WORKER_CONCURRENCY` | Worker | No | The number of runs at the same time |
| `WORKER_FLUSH_MS` | Worker | No | The interval between writes of run events |
| `API_WAIT_MAX_SECONDS` | Web | No | The maximum time that an API request waits for a run. The default is 20. |
| `PORT` | Worker | No | The port of the worker |

Do not give `KEYVAULT_PRIVATE_KEY` to the web tier.

### Deploy pipeline secrets

Set these secrets in the GitHub repository settings. A deploy step runs only when its secrets are set.

| Secret | Used by |
| --- | --- |
| `NEON_DATABASE_URL` | Migrations |
| `NETLIFY_AUTH_TOKEN`, `NETLIFY_SITE_ID` | Web deploy, rollback |
| `RENDER_API_KEY`, `RENDER_SERVICE_ID` | Worker deploy, rollback |

## Sign-in

Switchyard signs in users with Auth.js. You can turn on more than one method at the same time. The sign-in page shows only the methods that you set.

- **GitHub or Google.** Set `AUTH_SECRET`. Then set `AUTH_GITHUB_ID` and `AUTH_GITHUB_SECRET`, or `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET`, or both.
- **Email code.** Set `AUTH_SECRET` and `AUTH_RESEND_KEY`. The user gets a 6-digit code by email and types it on the sign-in page. Set `EMAIL_FROM` to an address that Resend verified.
- **Local accounts.** Set `AUTH_SECRET` and `AUTH_LOCAL=1`. Users sign in with an email and a password. This method needs no outside service. Set `AUTH_LOCAL_SIGNUP=1` to let a person make an account on the sign-in page.
- **OpenID Connect.** Set `AUTH_SECRET`, `AUTH_OIDC_ISSUER`, `AUTH_OIDC_ID` and `AUTH_OIDC_SECRET`. Users sign in with your identity provider, for example Keycloak, Entra ID or Okta.
- **Demo.** Set `SWITCHYARD_DEMO_AUTH=1`. Visitors open the shared demo workspace at `/demo`. The demo runs next to real sign-in. Leave the variable empty to turn the demo off.

A new user gets a personal workspace with the owner role. Set `AUTH_ALLOWED_EMAILS` to a comma list to limit who can sign in.

Sign-in is for users only. It is separate from the model keys that a team supplies.

See the [sign-in section of the deployment guide](docs/deployment.md#sign-in).

## Demo and user workspaces

A workspace is a demo workspace or a user workspace. The `tenants.demo` column holds the setting. `npm run db:seed` makes the demo workspaces. A workspace that a person gets at sign-in is a user workspace.

| Function | Demo workspace | User workspace |
| --- | --- | --- |
| Simulated model provider | Yes, it is the default | No. Each agent and each model router must have a model key. |
| Fault injection panel and seed | Yes | No. A run request that has `chaos` runs with no faults. |
| Sample tools (`crm.lookup_customer`, `kb.search`, `deploys.recent`) | Yes | No |
| Templates gallery | Yes | No |
| New members | No | Yes |
| Connectors | No, unless `SWITCHYARD_DEMO_EXTERNAL=1` | Yes |

The API and the worker do the checks, not only the pages. In a user workspace, the API refuses to start a run of a graph that uses the simulated model or a sample tool, and the worker fails such a run before the first step. A new user workspace starts empty: it has no workflows and no variables.

## Model providers

In the demo workspace, the simulated provider is the default and needs no key. In a user workspace, add a key on the **Keys** page. Then select the key on the agent node and select a model in the model picker.

The provider catalog is in `shared/src/model-providers.ts`. It has these entries:

| Provider | Adapter in the worker |
| --- | --- |
| Anthropic | Anthropic |
| Google Gemini | Gemini |
| OpenAI | OpenAI |
| OpenRouter | OpenAI |
| Groq | OpenAI |
| Mistral | OpenAI |
| Together AI | OpenAI |
| DeepSeek | OpenAI |
| xAI | OpenAI |
| Ollama | OpenAI |
| Custom (OpenAI-compatible base URL) | OpenAI |

An agent node can have a list of fallback models. If a model call fails, the engine tries the subsequent model in the list. The retry policy of the node applies to the full list.

A new OpenAI-compatible provider needs one catalog entry.

## Tests

```bash
npm run typecheck && npm test
```

The engine tests and the keyvault tests do not use a database. The integration tests in `backend/integration/` use the local Postgres. They test row-level security, roles, the queue contract, sealed keys, API keys, the public API, the webhook and schedule sync. They do not run when `DATABASE_URL` is not set.

`npm test` also runs the tests of the two API clients. The Python client tests need `python3`.

The Rust crates have their own tests. Run them with `cargo test` in each crate. The worker tests use the local Postgres (a full run with approval and resume, cancellation, scheduled runs and the dead-letter queue). Run them one at a time:

```bash
DATABASE_URL=... cargo test --manifest-path backend/worker-rs/Cargo.toml -- --test-threads=1
```

### Browser tests

The browser tests in `e2e/` use Playwright. They open the demo, run the triage workflow through a rejection and an approval, run a for-each workflow, add a sub-workflow node, save a new version of a workflow, run Python and TypeScript code nodes, and call the REST API with a key and with the two clients. They also make a local account and make sure that its workspace has no demo function. They use the local Postgres, the worker, the code runner and the web app.

```bash
npx playwright install chromium
```

```bash
npm run build && npm run e2e
```

Playwright starts the code runner, the worker and the web app if they do not run. The tests need `DATABASE_URL` and the key vault keys in `.env` or in the environment. The code node tests need `python3` and Node.js 22.18 or later.

## Pipeline

Three GitHub Actions workflows move a change from a pull request to production. `.github/pipeline.json` has the configuration. `.github/scripts/pipeline/` has the scripts and their tests.

```
pull request -> CI -> gate -> merge -> deploy -> smoke test
```

### 1. CI (`ci.yml`)

CI runs on each pull request and on each push to `main`.

- **Path routing.** The **changes** job reads the changed files and selects the lanes to run. The lanes are `node`, `rust`, `worker`, `schema`, `e2e` and `pipeline`. A lane that is not selected does not run.
- A change in `docs/` or in a `.md` file starts no lane.
- A change in `.github/`, or a file that no lane knows, starts all the lanes. A run on `main` starts all the lanes.
- **Browser tests.** The `e2e` lane builds the worker and the web app and runs the Playwright tests against a Postgres service container.
- **Gate.** The **gate** job passes only when each selected job passes. The branch protection for `main` uses `gate` as the one required check.

### 2. Merge (`merge.yml`)

The merge workflow runs after each CI run. It examines each open pull request against `main`.

| Condition | Action |
| --- | --- |
| CI failed, or the branch has a merge conflict | Adds the `needs-rework` label and a comment |
| CI passed and the pull request changes a protected path | Adds the `needs-approval` label. The owner examines the change and merges it. |
| CI passed and the branch is behind `main` | Merges `main` into the branch and starts CI again |
| CI passed and the branch is up to date | Merges the pull request with a squash merge |

The protected paths are `.github/`, the database migrations, the key vault packages and the sign-in code.

The pipeline does not merge a draft pull request, a pull request with the `hold` label or a pull request from a fork.

### 3. Deploy (`deploy.yml`)

The deploy workflow runs after each change to `main`. It does these steps in sequence:

1. **Migrations.** Applies the SQL migrations to the production database.
2. **Worker.** Waits for the Render deploy of the commit, or starts it if a worker path changed.
3. **Web.** Waits for the Netlify deploy of the commit and publishes it if necessary.
4. **Smoke test.** Requests `/login` and `/demo` on the live site and `/health` on the worker.
5. **Rollback.** If a step fails, the pipeline publishes the previous Netlify deploy, rolls the worker back to the previous Render deploy and opens an issue with the `deploy-failed` label.

The pipeline does not roll back migrations. Write each migration so that the previous version of the code can use the new schema.

For the full rules, the branch protection settings and the secrets, see [docs/deployment.md](docs/deployment.md#ci).

## Hosting

The hosted setup uses free tiers:

| Part | Service |
| --- | --- |
| Web and API | Netlify. The configuration is in `netlify.toml`. |
| Worker | Render, free web service. The blueprint is in `infra/render/render.yaml`. |
| Database | Neon Postgres |

The hosted setup has no code runner, because a code runner needs a paid service. Thus code nodes are available only in the self-host package.

A free Render service stops when it gets no requests. The builder starts the worker again when you open it, and the jobs stay in Postgres until the worker runs.

For the procedure, see [docs/deployment.md](docs/deployment.md).

## Self-hosting and on-premises

You can run the full stack with Docker on your own computer or server. The stack is Postgres, the migrations, the Rust worker, the code runner and the web app. It needs no internet connection after the images are on the computer.

```bash
./infra/selfhost/setup.sh
```

```bash
docker compose -f infra/selfhost/docker-compose.yml up -d
```

Then open http://localhost:3000 and select **Create an account**.

- `setup.sh` builds the three images and writes `infra/selfhost/.env` with new secrets.
- `bundle.sh` makes one archive with the images for a computer with no internet.
- Local accounts and OpenID Connect sign-in work with no internet connection.
- The code runner runs the code of code nodes in a container with limits. Read the [security notes](docs/self-hosting.md#code-nodes) before you let other persons write code.
- The `ollama` profile adds a local model server. The worker also reaches each OpenAI-compatible server on your network.

For the full procedure, see [docs/self-hosting.md](docs/self-hosting.md).

## More information

- [Architecture](docs/architecture.md)
- [API](docs/api.md)
- [Deployment](docs/deployment.md)
- [Self-hosting](docs/self-hosting.md)
- [Design direction](docs/design.md)
- [What we took from Flowise](docs/flowise-inspiration.md)

## License

Switchyard has the MIT license. See [LICENSE](LICENSE).
