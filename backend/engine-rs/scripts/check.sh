#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
crate="$(cd "$here/.." && pwd)"
root="$(cd "$crate/../.." && pwd)"
cd "$root"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

fail() {
  echo "SCHEMA/VECTOR DRIFT: $1 is stale."
  echo "Run: bash backend/engine-rs/scripts/gen.sh"
  exit 1
}

npx tsx "$here/gen-schema.mjs" >"$tmp/workflow.schema.json"
cargo typify "$tmp/workflow.schema.json" \
  --no-builder --map-type "indexmap::IndexMap" \
  --output "$tmp/schema.rs"
rustfmt --edition 2021 "$tmp/schema.rs"
npx tsx "$here/gen-vectors.mjs" >"$tmp/engine.json"
npx tsx "$here/primitives.mjs" >"$tmp/primitives.json"

diff -u "$crate/schema/workflow.schema.json" "$tmp/workflow.schema.json" || fail "schema/workflow.schema.json"
diff -u "$crate/src/schema.rs" "$tmp/schema.rs" || fail "src/schema.rs"
diff -u "$crate/tests/vectors/engine.json" "$tmp/engine.json" || fail "tests/vectors/engine.json"
diff -u "$crate/tests/vectors/primitives.json" "$tmp/primitives.json" || fail "tests/vectors/primitives.json"

echo "engine-rs: schema, Rust types and vectors are up to date"
