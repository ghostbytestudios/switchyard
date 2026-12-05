# What we took from Flowise

[Flowise](https://docs.flowiseai.com) is an open-source visual builder for LLM apps and agent flows. Switchyard has similar functions. We used the Flowise ideas that work well. We did not use the ideas that do not agree with a simulated, multi-tenant demo.

## Ideas we used

| Flowise idea | In Switchyard |
| --- | --- |
| Shared **flow state** that nodes read and write | `$state`. An agent writes it with `writeState`. The State tab of the run panel shows it. |
| Workspace **variables** in prompts | `$vars.<name>` from the `variables` table, for each workspace |
| References to **earlier node outputs** in prompts | `{{ nodes.<id>.output }}` templates |
| **Condition and router** nodes that branch the flow | Router node with named routes, a default route and skipped branches |
| **Human-in-the-loop** checkpoints | Approval node. It stops the run, and the run continues from a snapshot. |
| **Marketplace templates** | Templates gallery on the Workflows page |
| **Sticky notes** on the canvas | `note` nodes. The executor does not run them. |
| **A node panel** with search and categories, and drag and drop to the canvas | **Add node** in the builder opens the node palette. One catalog in `frontend/src/lib/graph-edit.ts` gives each node type its category and its description. |
| **A blank canvas** for a new flow | **New workflow** on the Workflows page. The workflow starts with one start node. |
| **Export and import** of flows as JSON | `GET /api/workflows/:id/export` makes the file. **Import JSON** on the Workflows page makes a new workflow from the file. |
| **Duplicate** a flow | **Duplicate** on the Workflows page. The copy starts at version 1. |
| **API endpoint for each flow** with API keys | `POST /api/hooks/:workflowId` with a hashed workspace API key |
| **Execution trace** for each node | Event stream, Events tab and the timeline lane |
| **Scheduled triggers** | `schedule` node with a cron expression and a time zone. The worker cron pass starts the runs. |

## Ideas we changed

- **A version history.** Each save makes a new version. **History** in the builder lists the versions and puts an old version on the canvas. A save then restores it as a new version.
- **Multi-tenant from the start**, with Postgres row-level security. Flowise is mostly for one tenant on a self-hosted server.
- **A separate worker and a durable queue (native in Postgres).** Runs continue after the serverless time limit, and after a free-tier worker stops for some time.
- **Deterministic simulated models with fault injection.** You do not need provider credentials.
- **Keys sealed for the worker only.** The web tier cannot decrypt the credentials.

## Ideas we did not use yet

- The large node library of LangChain integrations, document loaders and vector stores.
- Loops and iteration nodes. Graphs are DAGs at this time.
- An embeddable chat widget.
