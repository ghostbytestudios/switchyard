# 0002. A deterministic simulated model provider

**Status:** accepted

## Context

The demo must work without paid API calls. Failures, for example timeouts and incorrect output, must occur again in the same way. Then the demo can show retries and budgets.

## Decision

`ModelProvider` is an interface. The default implementation:

- Uses one seed for each node. The seed comes from the run seed and the node id.
- Uses personas to make realistic text and tool calls.
- Adds faults from the chaos settings of the run.

Real providers connect through a registry. Each team supplies its own key.

## Consequences

- The same seed gives the same run. Thus the tests are exact and the demos are repeatable.
- Token counts and cost are estimates. The UI tells the user this.
