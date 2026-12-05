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

docker build "$@" -f "$dir/web.Dockerfile" -t "$web_image" "$root"
docker build "$@" -f "$dir/worker.Dockerfile" -t "$worker_image" "$root"
docker build "$@" -f "$dir/runner.Dockerfile" -t "$runner_image" "$root"

echo "Built $web_image, $worker_image and $runner_image."
