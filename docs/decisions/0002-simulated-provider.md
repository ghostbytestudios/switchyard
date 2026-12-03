# 0002. A deterministic simulated model provider

**Status:** accepted

## Context
The demo must work without paid API calls, and failures (timeouts, bad output) must be reproducible to show off retries and budgets.

## Decision
`ModelProvider` is an interface. The default implementation is seeded per node (run seed plus node id), uses personas to produce plausible text and tool calls, and injects chaos from the run's settings. Real providers plug in through a bring-your-own-key registry.

## Consequences
The same seed replays the same run, which makes tests exact and demos repeatable. Token counts and cost are estimates and the UI says so.
