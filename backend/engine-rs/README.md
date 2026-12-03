# switchyard-engine (Rust)

This crate is a Rust port of the TypeScript workflow engine in `backend/engine`.
It is a pure library. It has no database code and no network code.

The port keeps the exact behavior of the TypeScript engine:

- the same graph rules, which include loop edges and the `maxRevisions` limit;
- the same run events, in the same order per node;
- the same seeded random number generator (`mulberry32` and `deriveSeed`), byte for byte.

## What the crate contains

- `src/rng.rs` — the seeded random number generator.
- `src/template.rs` — the `{{ ... }}` template resolver.
- `src/graph.rs` — the graph validation and the topological order.
- `src/provider.rs` — the deterministic simulated model provider.
- `src/tools.rs` — the built-in tools (`crm.lookup_customer`, `kb.search`, `deploys.recent`).
- `src/executor.rs` — the run loop.
- `src/schema.rs` — the graph types. A tool generates this file. Do not edit it by hand.

## Generated types

The graph types come from the zod schemas in `shared/`. The pipeline is zod to JSON Schema to Rust:

1. `scripts/gen-schema.mjs` reads the zod schemas and writes `schema/workflow.schema.json`.
2. `cargo typify` reads that JSON Schema and writes `src/schema.rs`.

To regenerate the types, the test vectors and the schema, run:

```
bash backend/engine-rs/scripts/gen.sh
```

The script needs `cargo-typify`. To install it, run:

```
cargo install cargo-typify --locked
```

## Cross-language test vectors

The TypeScript engine is the source of truth. `scripts/gen-vectors.mjs` runs that engine on
fixed seeds and graphs. It writes the event stream for each run to `tests/vectors/engine.json`.
`scripts/primitives.mjs` writes random-number-generator vectors to `tests/vectors/primitives.json`.

The Rust tests in `tests/vectors.rs` run the Rust engine on the same inputs. They check that the
Rust output matches the TypeScript output. The check compares each node event stream, the
non-node events in order, the final result and the snapshot.

Two of the graphs run branches in parallel. In a parallel run, the token count in a
`node.completed` event depends on the order of the parallel work. This order is not part of the
engine contract. For these graphs, the test does not compare that one field. The test still
compares the final token total and every other value.

## Drift check

CI runs `scripts/check.sh`. The script regenerates the schema, the Rust types and the vectors.
Then it compares them to the committed files. If a file is out of date, the check fails. To fix a
failure, run `scripts/gen.sh` and commit the result.

## Commands

```
cargo test
cargo fmt --check
cargo clippy --all-targets -- -D warnings
```

The engine is not yet connected to the worker. A later change does that work.
