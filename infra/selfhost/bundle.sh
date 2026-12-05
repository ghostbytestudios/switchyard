#!/usr/bin/env sh
set -eu

dir="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$dir/../.." && pwd)"

default_of() {
  grep "^$1=" "$dir/.env.example" | cut -d= -f2-
}

have_image() {
  docker image inspect "$1" >/dev/null 2>&1
}

with_ollama=0
out=""
for arg in "$@"; do
  case "$arg" in
    --with-ollama) with_ollama=1 ;;
    *) out="$arg" ;;
  esac
done

web_image="${SWITCHYARD_WEB_IMAGE:-$(default_of SWITCHYARD_WEB_IMAGE)}"
worker_image="${SWITCHYARD_WORKER_IMAGE:-$(default_of SWITCHYARD_WORKER_IMAGE)}"
runner_image="${SWITCHYARD_RUNNER_IMAGE:-$(default_of SWITCHYARD_RUNNER_IMAGE)}"
postgres_image="$(grep 'image: postgres:' "$dir/docker-compose.yml" | sed 's/.*image: //')"
ollama_image="${OLLAMA_IMAGE:-$(default_of OLLAMA_IMAGE)}"

if ! have_image "$web_image" || ! have_image "$worker_image" || ! have_image "$runner_image"; then
  "$dir/build.sh"
fi

set -- "$web_image" "$worker_image" "$runner_image" "$postgres_image"
if [ "$with_ollama" = 1 ]; then
  set -- "$@" "$ollama_image"
fi
for image in "$@"; do
  if ! have_image "$image"; then
    docker pull "$image"
  fi
done

version="${SWITCHYARD_VERSION:-$(git -C "$root" describe --tags --always 2>/dev/null || date +%Y%m%d)}"
name="switchyard-selfhost-$version"
out="${out:-$root/dist/$name.tar.gz}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

mkdir -p "$work/$name" "$(dirname "$out")"
docker save -o "$work/$name/images.tar" "$@"
chmod 644 "$work/$name/images.tar"
cp "$dir/docker-compose.yml" "$dir/setup.sh" "$work/$name/"
while IFS= read -r line; do
  case "$line" in
    SWITCHYARD_WEB_IMAGE=*) echo "SWITCHYARD_WEB_IMAGE=$web_image" ;;
    SWITCHYARD_WORKER_IMAGE=*) echo "SWITCHYARD_WORKER_IMAGE=$worker_image" ;;
    SWITCHYARD_RUNNER_IMAGE=*) echo "SWITCHYARD_RUNNER_IMAGE=$runner_image" ;;
    OLLAMA_IMAGE=*) echo "OLLAMA_IMAGE=$ollama_image" ;;
    *) echo "$line" ;;
  esac
done < "$dir/.env.example" > "$work/$name/.env.example"
cp "$root/docs/self-hosting.md" "$work/$name/README.md"
cp "$root/LICENSE" "$work/$name/LICENSE"
tar -C "$work" -czf "$out" "$name"

echo "Wrote $out."
