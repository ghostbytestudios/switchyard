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

The queue is native in Postgres. The `jobs` table holds the `run.execute` jobs. The worker is a Rust service, so it cannot use a queue library for Node.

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
- **Routers.** A router gets a value from a template. It follows the edge with the `route` that matches the value. The engine marks the nodes on the other routes as `skipped`. For conditions, model routers, loops, error branches and sub-workflows, see [Routing and control flow](#routing-and-control-flow).
- **Reliability.** Each node has retries with exponential backoff and jitter, and a timeout through `AbortSignal`. Each run has a step budget and a token budget.
- **Templates.** `{{ $input.text }}`, `{{ nodes.<id>.output }}`, `{{ $state.<key> }}`, `{{ $vars.<key> }}`.
- **Simulated provider.** Each node has a seeded PRNG (mulberry32). The seed comes from the run seed and the node id. Personas (triage, researcher, writer, reviewer) give the text and the tool calls. The chaos settings add failures, incorrect output and latency.

## Sign-in

Auth.js (NextAuth) signs in users with GitHub and Google over OAuth 2. The provider checks the identity of the user, so the project does not store passwords.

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

`switchyard_app` does not own the tables and does not have `BYPASSRLS`. Thus the `tenant_isolation` policies apply. If the code does not set the tenant, `app_tenant()` is null and no row matches.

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

A `provider_keys` row has a `provider`, an optional `model` and an optional `base_url`. The agent node's `model` field holds the key id. The worker opens the key with the Rust key vault and builds a Rust adapter.

The worker has three adapters: Anthropic, Google Gemini and OpenAI. They live in the worker, not the engine, so the engine keeps no network code. Before a run, the worker builds an adapter for each non-simulated model the graph uses, which includes the fallback models, and passes the set to the engine. An agent node with the model `simulated` uses the deterministic provider in the engine. Each adapter raises a retryable error on HTTP 429, 529 and 5xx.

`shared/src/model-providers.ts` is the provider catalog. Each entry has an id, a wire format and, for an OpenAI-compatible provider, a base URL. The web tier writes the id and the base URL into the `provider_keys` row. The worker uses the OpenAI adapter for each provider id that is not `anthropic` or `gemini`. Thus a new OpenAI-compatible provider needs one catalog entry and no change to the worker.

The worker removes the opened keys of a run from each run event before it writes the event.

## Connectors

The **Connectors** page has three parts: connections, custom tools and MCP servers.

A `connections` row holds a sealed secret for one API host. The types are bearer token, header, basic sign-in and query parameter. The API seals the secret with the same key vault as a model key, thus only the worker can open it. The worker adds the secret to a request only when the host of the request is the host of the connection, and only on HTTPS. It does not follow a redirect for a request that has a secret.

An `http` node sends one HTTP request. The engine resolves the templates in the URL, the headers and the body, and then calls the host tool `http.request`. The engine has no network code. The worker gives the engine a tool host through the `ToolHost` trait, and the tool host sends the request. When the body template is JSON, the engine puts each template in as a JSON value, thus quotes in the text cannot break the body. The output of the node has `status`, `headers` and `body`. A status of 400 or more fails the node. The node tries again after 408, 425, 429 and 5xx. The worker reads a maximum of 1 MB of a response.

A `custom_tools` row is one HTTP request with a name, a description and a JSON Schema for its parameters. An agent or a tool node gives the arguments. The request can use `{{ args.name }}` and `{{ $vars.name }}`. The worker percent-encodes each argument that goes into the URL.

An `mcp_servers` row holds the URL of an MCP server and an optional connection. The web tier cannot open a secret, thus the worker lists the tools. The API sets the row to `pending`, a loop in the worker calls `tools/list` and writes the tools into the row. A tool shows in the builder as `server.tool`. The client in `backend/worker-rs/src/tools/mcp.rs` uses Streamable HTTP. It sends the request metadata of protocol version 2026-07-28 first. If the server does not answer that, the client does the `initialize` handshake of the older versions and keeps the session for the run. A tool result with `isError` goes back to the agent as a result, thus the model can correct its call.

An agent can call only the tools in its `tools` list. An agent cannot have `http.request` as a tool.

### Outbound address checks

The worker resolves each host name before it connects and refuses loopback, private, link-local, shared and metadata addresses. This applies to the model adapters, the HTTP request node, the custom tools and the MCP client. The check is in `backend/worker-rs/src/net.rs`. It uses the address that the connection then uses, thus a second DNS answer cannot change the result. `SWITCHYARD_ALLOW_PRIVATE_HOSTS=1` turns the check off for a worker that must call a local server.

### The demo workspace

Each visitor can change the demo workspace. Connections, HTTP request nodes, custom tools and MCP servers are off there. The `tenants.external_access` column holds the setting, and the API and the worker both check it. `SWITCHYARD_DEMO_EXTERNAL=1` turns the features on for local development.

The `tenants.demo` column marks a demo workspace. The seed sets it. A workspace that `provisionUser` makes at sign-in has `demo = false`. These functions are available only when the column is true:

- **The simulated model.** The value `simulated` stays valid in the graph schema, thus a graph can be saved before a model key exists. In a user workspace, the builder shows the value as "Select a model".
- **Fault injection.** `startRun` stores the `chaos` of the request only for a demo workspace. For a user workspace it stores zero rates, and the worker also ignores the stored value.
- **The sample tools** of the engine (`crm.lookup_customer`, `kb.search`, `deploys.recent`). `listWorkspaceTools` gives them only for a demo workspace.
- **The templates.** `createFromTemplate` gives status 403 in a user workspace.

`demoOnlyProblems` in `shared/src/demo.ts` finds the nodes of a graph that use the simulated model or a sample tool. The builder shows the result and disables **Run workflow**. `startRun` refuses the run with status 400. The worker does the same check on the graph and on its sub-workflows before the first step, because a scheduled run does not go through `startRun`. A refused run gets the status `failed` and the cause in its error. The worker does not try it again.

`addMember` gives status 403 in a demo workspace, thus a demo workspace does not show in the account of a user. The session has the setting as `session.active.demo`, and the pages use it to show or hide the fault injection panel, the templates and the text about simulated numbers.

The worker removes the opened secrets of a run from each event, and from the output, the snapshot and the error of the run.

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

## Routing and control flow

Only the Rust engine runs the functions in this section. The TypeScript engine refuses a graph that uses one of them, and the web tier does not run graphs. The tests are in `backend/engine-rs/tests/control_flow.rs`.

### Conditions

A route of a router can have a list of conditions in place of one exact value. The route applies when all conditions are true, or when one condition is true (`match: "any"`). The first route that applies wins. If no route applies, the run follows the default route.

| Operator | Test |
| --- | --- |
| `equals`, `not_equals` | The text is the same, or is not the same. |
| `contains`, `not_contains` | The text has the other text in it, or does not. For a list, the test is that one item is equal to the other text. |
| `starts_with`, `ends_with` | The text starts or ends with the other text. |
| `matches` | The text matches a regular expression. |
| `gt`, `gte`, `lt`, `lte` | Number comparison. The condition is false when a side is not a number. |
| `is_empty`, `is_not_empty` | The value is null, blank text, an empty list or an empty object, or is not. |

`ignoreCase` makes a text test ignore the letter case. A condition without a `value` tests the value of the router. The regular expressions use the Rust `regex` crate. They run in linear time, so a pattern from a user cannot stall the worker. They do not support look-around and back-references. A pattern that is not valid fails the node.

### Model router

A `model_router` node sends its input and the list of routes, each with a description, to a model. The model answers with one route. An answer that is not a route selects the default route, and the output then has `fallback: true`. The node has retries, and it uses a workspace model key or the simulated model. The simulated model selects the route whose name and description share the most words with the input.

### Error branch

An agent, a tool, an HTTP request, a model router and a sub-workflow node have an error output. An edge from that output has `when: "error"`. When the node fails after its retries, the run follows the error edges, and the output of the node is `{ "error": "..." }`. The `node.failed` event then has `handled: true`. Without an error edge, a failed node fails the run. A run that is over its token budget fails also when the node has an error edge.

### For-each and loop

A `foreach` node and a `loop` node repeat a group of nodes, the body. These are the rules:

- The node has an `each` output and a `done` output. The body is all nodes that you can reach from the `each` output.
- Exactly one loop edge (`loop: true`) goes from the last node of the body back to the node. The output of that last node is the result of the round.
- An edge into the body must start at the node or in the body. An approval node cannot be in the body.

A `foreach` node gets a list from a template. JSON text of a list is also correct. The node fails if the list is longer than `maxItems` (a maximum of 200). In the body, `{{ nodes.<id>.output.item }}` is the item and `{{ nodes.<id>.output.index }}` is its position. After the last item, the output is `{ count, results }`. The items run one after the other.

A `loop` node tests its conditions after each round. It stops when the conditions are true or after `maxIterations` rounds (a maximum of 50). After the loop, the output is `{ rounds, results, stopped }`, and `stopped` is `condition` or `limit`.

The forward graph stays acyclic, because a loop edge is not a forward edge. After each round the engine resets the nodes of the body. The run snapshot keeps the position of each loop, so a run that waits for an approval after a loop resumes correctly. Each round adds the steps of the body to the step budget. The token budget does not change.

### Sub-workflow

A `subworkflow` node runs the current version of a different workflow of the same workspace. The `input` template gives the input of that workflow. An object goes in as it is, and text goes in as `{ "text": "..." }`. The output of the node is the output of the workflow.

With an `items` template, the node runs the workflow one time for each item of the list. `{{ $item }}` and `{{ $index }}` are available in the `input` template. `concurrency` (from 1 to 8) is the number of runs that the engine does at the same time, each on its own thread. The output is `{ count, results }`, and the results keep the sequence of the list.

These are the limits:

- A sub-workflow cannot wait for an approval. The node fails if the workflow stops at an approval node.
- Sub-workflows can be 3 levels deep. One run loads a maximum of 20 workflows.
- The tokens of a sub-workflow count for the token budget of the parent run. Each sub-workflow run has its own step budget.
- The worker loads the graphs in the tenant transaction, so a node cannot run a workflow of a different workspace. The save check refuses a workflow that does not exist and a node that runs its own workflow.
- The run trace shows one `subworkflow.node` event for each node of the sub-workflow that completes or fails. It does not show the tokens of those nodes as a stream.

## Custom code

A `code` node runs code that you write. The engine has no code for this. The worker gives the engine a hook, and the hook sends the code to the code runner. The code runner is the Rust service in `backend/runner-rs/`. It is a part of the self-host package only.

### The code

The code defines one function, `main(ctx)`. The value that `main` gives back is the output of the node. The value must be JSON data.

```python
def main(ctx):
    text = str(ctx["input"].get("text", ""))
    return {"words": len(text.split())}
```

```ts
export function main(ctx: { input: { text?: string } }) {
  return { words: (ctx.input.text ?? '').split(/\s+/).filter(Boolean).length };
}
```

| Language | Runtime | Notes |
| --- | --- | --- |
| Python | Python 3.12 | `main` can be an `async` function. |
| JavaScript | Node.js 24 | The code is an ES module. Use `export function main` or a default export. `main` can be an `async` function. |
| TypeScript | Node.js 24 | Node.js removes the types and then runs the code. It does not check the types. |

`ctx` has these fields:

| Field | Contents |
| --- | --- |
| `input` | The input of the run. For a tool, the arguments from the model. |
| `state` | The flow state |
| `vars` | The workspace variables |
| `nodes` | The output of each node that completed |
| `stream(text)` | Shows text in the run panel while the code runs, as an agent shows its tokens |
| `usage(...)` | Adds model tokens to the token count of the run |

Text that the code prints goes to the log of the node in the run panel. The run panel shows the first 200 lines.

### Packages

A code node has a list of packages, a maximum of 20. Python packages come from pip and JavaScript packages come from npm. A package can have a version, for example `langchain==0.3.7` or `zod@3`. The code runner installs each set of packages one time and keeps it in a cache. The first run with a new set is slower.

With packages, the code can use a library such as LangChain or call a model with the SDK of the provider. Call `ctx.usage` with the token counts, so that the token budget of the run stays correct:

```python
def main(ctx):
    reply = call_your_model(ctx["input"]["text"])
    ctx.usage(input_tokens=reply.input_tokens, output_tokens=reply.output_tokens)
    ctx.stream(reply.text)
    return {"text": reply.text}
```

In JavaScript and TypeScript, the call is `ctx.usage({ inputTokens, outputTokens })`.

### Limits

| Limit | Value |
| --- | --- |
| Time | From 1 to 300 seconds for each node. The default is 60 seconds. |
| Memory | From 128 to 4096 MB for each node. The default is 512 MB. |
| Output | 1 MB of JSON |
| Log | 256 KB for each of the two output streams |
| Code | 50,000 characters |
| Runs at the same time | `RUNNER_SLOTS`. The default is 4. |

The code runner stops the code at the time limit and at the memory limit. It measures the memory of all processes of the run each 100 ms. The node then fails with a message that gives the cause. If a person cancels the run, the worker closes the connection and the code runner stops the code.

### Secrets

Code does not get the secrets of the workspace. A code node names the connections and the model keys that it needs, a maximum of 10. The worker opens only those secrets and sends them with the code. The code reads each secret as an environment variable with the name that you gave. A model key also gives `NAME_BASE_URL` and `NAME_MODEL`.

The worker removes the values of the secrets from the log, the streamed text, the output and the error message before it stores them. This protects against accidents only. Code that has a secret can send it to an address on the network.

### Code as a tool

A code node with the **tool** setting is a tool for agents. It has a name, a description for the model and a JSON Schema for the arguments. Such a node has no connections and does not run as a step. An agent that lists the tool can call it. The engine then runs the code with the arguments as `ctx.input` and gives the result to the model. The log lines and the tokens go to the agent node. Text from `ctx.stream` does not show for a tool.

### The code runner

The worker sends `POST /run` with the bearer token `CODE_RUNNER_TOKEN`. The answer is a stream of JSON lines: `log`, `text`, `usage`, `ping`, and one `result` line at the end. The code runner refuses all requests if its token is shorter than 16 characters.

For each run, the code runner does these steps:

1. It takes a free slot. Each slot has its own user ID that is not root.
2. It makes an empty folder for the run and writes the code and the context there.
3. It starts the code as the user of the slot, in a new process group, with a clean environment that has only the secrets of the node.
4. It reads the output, applies the limits and sends the lines to the worker.
5. It stops all processes of that user and deletes the folder.

These are the security limits. Read them before you let other persons write code.

- The isolation is a container with a read-only file system, no added privileges and a small set of capabilities. It is not a virtual machine. Run the code runner only for persons that you trust to some degree.
- The code has a network connection. It can call the internet and each address that the `sandbox` network reaches. This includes the HTTP port of the worker, but not Postgres and not the web app.
- Code nodes are not available in the demo workspace or when `CODE_RUNNER_URL` is not set. The API refuses to save such a workflow and the worker refuses to run it.
- The TypeScript reference engine does not run code nodes.

## Public API

The routes under `frontend/src/app/api/v1/` are the public API. The use cases are in `backend/api/src/public.ts`. For the addresses and examples, see [API](api.md).

- **Sign-in.** A route reads the workspace API key from the `Authorization` header and finds the row by the SHA-256 hash of the key. The key gives a context with the workspace, the editor role and `via: api`. The same tenant transaction and row-level security apply as for a signed-in user. The session cookie has no effect on these routes.
- **Wait.** A request with `wait` reads the run each 250 ms until the run stops or the time ends. The web tier does this. The worker does not change.
- **Events.** The stream uses the same reader as the builder. It closes after 20 seconds, and the caller connects again.
- **Signed webhooks.** `POST /api/v1/hooks/{id}` needs no key. The route reads the raw body, finds the webhook row, opens its signing secret and compares the signature in constant time before it starts the run. The secret is in the `webhooks` table, encrypted with AES-256-GCM. The key comes from `AUTH_SECRET` and the workspace id with HKDF, so the web tier can open the secret and the worker key is not necessary. The code is in `backend/api/src/webhooks.ts`.
- **Reference.** `backend/api/src/openapi.ts` is the OpenAPI document. The page at `/docs/api` shows it. A test compares the document with the route files, so a new route without an entry fails the test.
- **Clients.** `sdk/typescript` and `sdk/python` call the API. The browser tests run the two clients against the web app, the worker and Postgres.

## Events

`shared/src/events.ts` defines all event shapes with zod. A pure reducer in the browser (`frontend/src/lib/run-state.ts`) applies the events. The same reducer applies the live stream and the events after a page reload.
