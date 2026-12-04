# 0014. Connectors: connections, the HTTP request node, custom tools and MCP

**Status:** accepted. This record builds on [ADR 0010](0010-real-provider-adapters.md) and [ADR 0013](0013-open-model-providers.md).

## Context

A workflow could call only three built-in tools with fixed data. A team could not call its own API, give an agent a tool of its own, or use an MCP server. The project owner wants each team to bring its own integrations, and wants the run-time code in Rust.

A request to an address that a user typed is a risk. The worker runs in a private network, and it holds secrets.

## Decision

- Keep the engine free of network code. The engine calls a tool host through the `ToolHost` trait. The worker implements the trait. The TypeScript engine uses its tool registry for the same purpose, and the test vectors use a stub tool on each side.
- Add an `http` node type. The engine resolves the templates and calls the host tool `http.request`. A new node type does not change the graphs that are already in the database.
- Put a JSON body together from values, not from text. The engine parses the body template as JSON and resolves the templates in each string.
- Store a secret as a connection that is bound to one host. Seal it with the key vault. Send it only to that host, only on HTTPS, and never through a redirect.
- Make a custom tool one HTTP request with a JSON Schema for its parameters. Percent-encode each argument that goes into the URL, because a model writes the arguments.
- Let the worker list the tools of an MCP server, because only the worker can open a secret. Use a status column and a loop in the worker. Do not add a second job type to the queue.
- Use Streamable HTTP for MCP. Send protocol version 2026-07-28 first, and do the `initialize` handshake of the older versions when the server does not answer. Store which of the two the server uses.
- Check each outbound address in the worker after DNS resolution. Refuse private addresses by default.
- Keep all of these features off in the demo workspace, in the API and in the worker.
- Let an agent call only the tools in its list. Do not let an agent have `http.request`.

## Consequences

- A team can call an API, make a tool and use an MCP server without a source change.
- A local model server or a local API needs `SWITCHYARD_ALLOW_PRIVATE_HOSTS=1` on the worker.
- An MCP server that needs OAuth sign-in in the browser does not work. A server with a static token works through a connection.
- The MCP client does not give input to a tool that asks for it, and it does not listen for list changes. The owner refreshes the tools on the Connectors page.
- The HTTP request node does not encode the values that go into its URL. The author of the workflow controls the template. A custom tool encodes its arguments.
- A worker with the old code refuses a graph that has an `http` node. Deploy the worker before the web tier, or at the same time.
- A blocking request holds its worker thread until the timeout. A cancel stops the run before the next request, not during a request.
