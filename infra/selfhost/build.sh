#!/usr/bin/env sh
set -eu

dir="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$dir/../.." && pwd)"

default_of() {
  grep "^$1=" "$dir/.env.example" | cut -d= -f2-
}

web_image="${SWITCHYARD_WEB_IMAGE:-$(default_of SWITCHYARD_WEB_IMAGE)}"
worker_image="${SWITCHYARD_WORKER_IMAGE:-$(default_of SWITCHYARD_WORKER_IMAGE)}"
runner_image="${SWITCHYARD_RUNNER_IMAGE:-$(default_of SWITCHYARD_RUNNER_IMAGE)}"
only="${1:-all}"

case "$only" in
  all|web|worker|runner) ;;
  *)
    echo "Usage: build.sh [web|worker|runner]"
    exit 1
    ;;
esac

set --
if [ -n "${SWITCHYARD_CA_BUNDLE:-}" ]; then
  set -- --secret "id=ca_bundle,src=$SWITCHYARD_CA_BUNDLE"
fi
for name in HTTP_PROXY HTTPS_PROXY NO_PROXY http_proxy https_proxy no_proxy; do
  if [ -n "$(printenv "$name" || true)" ]; then
    set -- "$@" --build-arg "$name"
  fi
done
if [ -n "${SWITCHYARD_BUILD_NETWORK:-}" ]; then
  set -- "$@" --network "$SWITCHYARD_BUILD_NETWORK"
fi

built=""
if [ "$only" = all ] || [ "$only" = web ]; then
  docker build "$@" -f "$dir/web.Dockerfile" -t "$web_image" "$root"
  built="$built $web_image"
fi
if [ "$only" = all ] || [ "$only" = worker ]; then
  docker build "$@" -f "$dir/worker.Dockerfile" -t "$worker_image" "$root"
  built="$built $worker_image"
fi
if [ "$only" = all ] || [ "$only" = runner ]; then
  docker build "$@" -f "$dir/runner.Dockerfile" -t "$runner_image" "$root"
  built="$built $runner_image"
fi

echo "Built:$built"
