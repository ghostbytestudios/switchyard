# 0010. Real provider adapters

**Status:** accepted. This record builds on [ADR 0002](0002-simulated-provider.md).

## Context

The simulated provider runs the demo with no cost and with repeatable output. The project now needs real models too. [ADR 0002](0002-simulated-provider.md) planned real providers through a registry. The registry was empty, so every real model gave an error.

The database, the sealed-key store and the worker are built. The `provider_keys` table holds a sealed key for each team. The worker opens the key and asks the registry for an adapter. Only the adapters were missing.

The engine must stay pure. The architecture says the engine has no network code. Thus the adapters cannot live in the engine.

Some teams run a model on their own computer. A local server, for example Ollama or LM Studio, speaks the OpenAI API. The OpenAI adapter must reach such a server.

## Decision

- Put the adapters in a new package, `@switchyard/providers`. The engine keeps the empty registry and the `ModelProvider` interface. The engine stays pure.
- Build two adapters: Anthropic and OpenAI. The `provider_keys` table already allows these two providers.
- Each adapter maps the chat request to the provider stream API. It emits text, tool calls and token use. It raises a retryable error on HTTP 429, 529 and 5xx. It raises a plain error on 4xx.
- The worker calls `registerByokProviders` at start. This writes the two adapters into the engine registry. The worker is the only place with network adapters.
- Add two optional columns to `provider_keys`: `model` and `base_url`. The agent node's `model` field holds the key id. The adapter uses the key's `model`, or a default model for the provider.
- The OpenAI adapter uses `base_url` to reach a local OpenAI-compatible server. The default is the OpenAI API.
- Inject `fetch` into each adapter. Thus the tests run with no network and no key.

## Consequences

- The engine has no network code. The tests of the engine stay fast and repeatable.
- A team uses a real model with a key. The team sets the model and, for OpenAI, the base URL.
- A team runs a local model with one OpenAI key. The base URL points to the local server. The key can be any value, because a local server does not check it.
- The default models are `claude-sonnet-5-5` for Anthropic and `gpt-4o` for OpenAI. A team can set another model on the key.
- Token use and cost come from the provider. The simulated provider still gives estimates.
