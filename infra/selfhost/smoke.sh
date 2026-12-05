#!/usr/bin/env sh
set -eu

base="${1:-http://localhost:3000}"

try() {
  curl --fail --silent --show-error --output /dev/null --max-time 10 \
    --retry 30 --retry-delay 3 --retry-all-errors "$1"
}

try "$base/login"
try "$base/api/worker/wake"

dir="$(cd "$(dirname "$0")" && pwd)"
compose="${COMPOSE_FILE:-$dir/docker-compose.yml}"
if docker compose -f "$compose" ps --status running --services 2>/dev/null | grep -qx runner; then
  docker compose -f "$compose" exec -T runner switchyard-runner --selftest
  echo "The code runner runs code as a user that is not root."
fi

echo "The web app and the worker answer at $base."
