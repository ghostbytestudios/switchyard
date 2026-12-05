#!/usr/bin/env sh
set -eu

base="${1:-http://localhost:3000}"

try() {
  curl --fail --silent --show-error --output /dev/null --max-time 10 \
    --retry 30 --retry-delay 3 --retry-all-errors "$1"
}

try "$base/login"
try "$base/api/worker/wake"

echo "The web app and the worker answer at $base."
