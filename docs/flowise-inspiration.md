# What we took from Flowise

[Flowise](https://docs.flowiseai.com) is an open-source visual builder for LLM apps and agent flows. Switchyard covers similar ground, so we adopted what works well there and left out what doesn't fit a simulated, multi-tenant demo.

## Adopted

| Flowise idea | In Switchyard |
| --- | --- |
| Shared **flow state** that nodes read and write | `$state`, written by an agent's `writeState` and shown in the run panel's State tab |
| Workspace **variables** referenced in prompts | `$vars.<name>` from the `variables` table, per workspace |
| Referencing **earlier node outputs** in prompts | `{{ nodes.<id>.output }}` templates |
| **Condition / router** nodes that branch the flow | Router node with named routes, a default route and skipped branches |
| **Human-in-the-loop** checkpoints | Approval node that pauses the run and resumes from a snapshot |
| **Marketplace templates** to start from | Templates gallery on the Workflows page |
| **Sticky notes** on the canvas | `note` nodes, ignored by the executor |
| **Export and import** flows as JSON | `GET /api/workflows/:id/export`; import is the same shape through `PUT` |
| **API endpoint per flow** with API keys | `POST /api/hooks/:workflowId` with a hashed workspace API key |
| **Execution trace** per node | Event stream, Events tab and the timeline lane |

## Done differently

- **Multi-tenant from the start** with Postgres row-level security, where Flowise is mostly single-tenant self-hosting.
- **A separate worker and a durable queue**, so runs survive serverless time limits and a sleeping free-tier worker.
- **Deterministic simulated models with fault injection** instead of requiring provider credentials.
- **Keys sealed for the worker only**, rather than credentials the web tier can decrypt.

## Not adopted (yet)

- The large node library of LangChain integrations, document loaders and vector stores.
- Loops and iteration nodes (graphs are DAGs for now).
- An embeddable chat widget.
