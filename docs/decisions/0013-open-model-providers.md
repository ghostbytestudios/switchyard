# 0013. Open model providers and agent control

**Status:** accepted. This record builds on [ADR 0010](0010-real-provider-adapters.md).

## Context

The database permitted two provider names, `anthropic` and `openai`. A team that used a different provider had to add an OpenAI key with a base URL. The builder had no model field, so a user could select a real model only through the JSON import. The model name was on the key, so one key gave one model. A user could not tune a model call.

The project owner wants the run-time code in Rust. The TypeScript adapters in `@switchyard/providers` do not run in production.

## Decision

- Put a provider catalog in `shared/src/model-providers.ts`. The catalog has Anthropic, OpenAI, Google Gemini, OpenRouter, Groq, Mistral, Together AI, DeepSeek, xAI, Ollama and a custom OpenAI-compatible entry.
- Replace the two-name check on `provider_keys.provider` with a format check. The API refuses an id that is not in the catalog.
- The web tier writes the base URL of the catalog entry into the key row. The worker does not hold a second catalog. It uses the OpenAI adapter for each id that is not `anthropic` or `gemini`.
- Add a Gemini adapter to the worker. It uses the `streamGenerateContent` API and returns the thought signature of each function call.
- Add a model picker to the agent node. Add the optional settings `modelName`, `temperature`, `maxOutputTokens`, `maxTurns`, `outputSchema` and `fallbacks`.
- Make each new field optional in the zod schema. The Rust types reject an unknown field and need each field that is not optional. An optional field lets the worker read the graphs that are already in the database.
- Check the output schema in the engine with a small subset of JSON Schema. The two engines have the same check and the same messages. The test vectors compare them.
- Do the fallback in the engine, inside one attempt. The retry policy of the node then applies to the full list of models.
- Build the new adapters and the new adapter behavior only in Rust. The TypeScript adapters stay as they are.

## Consequences

- A team can use a different provider with one key and no source change.
- A new OpenAI-compatible provider needs one catalog entry.
- The schema check is not a full JSON Schema validator. The engine ignores a keyword that it does not support.
- The cost estimate of a run uses one price for all models. It is not correct for most providers.
- A worker with the old code refuses a graph that has a new field. Deploy the worker before the web tier, or at the same time.
- The Anthropic and Gemini adapters get the output schema only through the instructions. They do not use the structured output feature of the provider.
