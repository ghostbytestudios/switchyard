#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
crate="$(cd "$here/.." && pwd)"
root="$(cd "$crate/../.." && pwd)"
cd "$root"

npx tsx "$here/gen-schema.mjs" >"$crate/schema/workflow.schema.json"
cargo typify "$crate/schema/workflow.schema.json" \
  --no-builder --map-type "indexmap::IndexMap" \
  --output "$crate/src/schema.rs"
rustfmt --edition 2021 "$crate/src/schema.rs"

npx tsx "$here/gen-vectors.mjs" >"$crate/tests/vectors/engine.json"
npx tsx "$here/primitives.mjs" >"$crate/tests/vectors/primitives.json"

echo "regenerated schema, Rust types and test vectors"
