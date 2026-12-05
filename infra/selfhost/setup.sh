#!/usr/bin/env sh
set -eu

dir="$(cd "$(dirname "$0")" && pwd)"
env_file="$dir/.env"

default_of() {
  grep "^$1=" "$dir/.env.example" | cut -d= -f2-
}

have_image() {
  docker image inspect "$1" >/dev/null 2>&1
}

web_image="${SWITCHYARD_WEB_IMAGE:-$(default_of SWITCHYARD_WEB_IMAGE)}"
worker_image="${SWITCHYARD_WORKER_IMAGE:-$(default_of SWITCHYARD_WORKER_IMAGE)}"
runner_image="${SWITCHYARD_RUNNER_IMAGE:-$(default_of SWITCHYARD_RUNNER_IMAGE)}"

new_token() {
  docker run --rm --network none "$web_image" node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))"
}

if ! have_image "$web_image" || ! have_image "$worker_image" || ! have_image "$runner_image"; then
  if [ -f "$dir/images.tar" ]; then
    echo "Loading the images from $dir/images.tar."
    docker load -i "$dir/images.tar"
  elif [ "${web_image#*/}" != "$web_image" ] && [ "${worker_image#*/}" != "$worker_image" ]; then
    echo "Getting the images from the registry."
    docker pull "$web_image"
    docker pull "$worker_image"
    if [ "${runner_image#*/}" != "$runner_image" ]; then
      docker pull "$runner_image"
    elif ! have_image "$runner_image" && [ -f "$dir/runner.Dockerfile" ]; then
      echo "Building the image of the code runner from the source."
      "$dir/build.sh" runner
    fi
  elif [ -f "$dir/web.Dockerfile" ]; then
    echo "Building the images from the source."
    "$dir/build.sh"
  else
    echo "The images $web_image, $worker_image and $runner_image are not on this computer."
    exit 1
  fi
fi

if [ -f "$env_file" ]; then
  if grep -q '^CODE_RUNNER_TOKEN=..*' "$env_file"; then
    echo "$env_file is already there. The secrets did not change."
    exit 0
  fi
  runner_token="$(new_token)"
  if [ -z "$runner_token" ]; then
    echo "Could not make the token of the code runner."
    exit 1
  fi
  grep -v -e '^CODE_RUNNER_TOKEN=' -e '^CODE_RUNNER_URL=' -e '^SWITCHYARD_RUNNER_IMAGE=' "$env_file" > "$env_file.new" || true
  {
    echo ""
    echo "SWITCHYARD_RUNNER_IMAGE=$runner_image"
    echo "CODE_RUNNER_URL=$(default_of CODE_RUNNER_URL)"
    echo "CODE_RUNNER_TOKEN=$runner_token"
  } >> "$env_file.new"
  chmod 600 "$env_file.new"
  mv "$env_file.new" "$env_file"
  echo "$env_file is already there. The other secrets did not change. It now has a token for the code runner."
  exit 0
fi

keys="$(docker run --rm --network none "$web_image" node tools/generate-keys.mjs)"
public_key="$(printf '%s\n' "$keys" | grep '^KEYVAULT_PUBLIC_KEY=' | cut -d= -f2-)"
private_key="$(printf '%s\n' "$keys" | grep '^KEYVAULT_PRIVATE_KEY=' | cut -d= -f2-)"
secrets="$(docker run --rm --network none "$web_image" node -e "const c=require('node:crypto');console.log(c.randomBytes(24).toString('hex'));console.log(c.randomBytes(32).toString('base64'))")"
postgres_password="$(printf '%s\n' "$secrets" | sed -n 1p)"
auth_secret="$(printf '%s\n' "$secrets" | sed -n 2p)"

runner_token="$(new_token)"

if [ -z "$public_key" ] || [ -z "$private_key" ] || [ -z "$postgres_password" ] || [ -z "$auth_secret" ] || [ -z "$runner_token" ]; then
  echo "Could not make the secrets."
  exit 1
fi

umask 077
while IFS= read -r line; do
  case "$line" in
    POSTGRES_PASSWORD=*) echo "POSTGRES_PASSWORD=$postgres_password" ;;
    AUTH_SECRET=*) echo "AUTH_SECRET=$auth_secret" ;;
    KEYVAULT_PUBLIC_KEY=*) echo "KEYVAULT_PUBLIC_KEY=$public_key" ;;
    KEYVAULT_PRIVATE_KEY=*) echo "KEYVAULT_PRIVATE_KEY=$private_key" ;;
    SWITCHYARD_WEB_IMAGE=*) echo "SWITCHYARD_WEB_IMAGE=$web_image" ;;
    SWITCHYARD_WORKER_IMAGE=*) echo "SWITCHYARD_WORKER_IMAGE=$worker_image" ;;
    SWITCHYARD_RUNNER_IMAGE=*) echo "SWITCHYARD_RUNNER_IMAGE=$runner_image" ;;
    CODE_RUNNER_TOKEN=*) echo "CODE_RUNNER_TOKEN=$runner_token" ;;
    *) echo "$line" ;;
  esac
done < "$dir/.env.example" > "$env_file"

echo "Wrote $env_file with new secrets."
