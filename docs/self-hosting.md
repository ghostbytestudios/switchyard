# Self-hosting

You can run Switchyard on your own computer or server with Docker. The stack needs no internet connection after the images are on the computer.

## The parts

| Service | Image | Function |
| --- | --- | --- |
| `postgres` | `postgres:17-alpine` | The database. The data is in the `postgres-data` volume. |
| `migrate` | `switchyard-web` | Applies the SQL migrations, then stops. It runs before the worker and the web app each time you start the stack. |
| `worker` | `switchyard-worker` | The Rust worker. It runs the workflows and the schedules. |
| `web` | `switchyard-web` | The web app and the API, on port 3000. |
| `seed` | `switchyard-web` | Optional. Adds the demo workspaces. Only the `demo` profile starts it. |
| `ollama` | `ollama/ollama` | Optional. A local model server. Only the `ollama` profile starts it. |

The files are in `infra/selfhost/`.

| File | Function |
| --- | --- |
| `docker-compose.yml` | The services |
| `.env.example` | The template for the settings |
| `setup.sh` | Gets the images and writes `.env` with new secrets |
| `build.sh` | Builds the two Switchyard images from the source |
| `bundle.sh` | Makes one archive for a computer with no internet |
| `web.Dockerfile`, `worker.Dockerfile` | The image definitions |

## Before you start

You must have Docker Engine with Docker Compose v2. You do not need Node or Rust on the computer.

## Install from the source

Do this procedure on a computer with an internet connection.

1. Get the repository.
2. Build the images and make the secrets:

   ```bash
   ./infra/selfhost/setup.sh
   ```

   The first build takes some minutes. The script writes `infra/selfhost/.env` with a database password, an `AUTH_SECRET` and a key vault key pair. It does not change a `.env` file that is already there.

3. Start the stack with the demo workspaces:

   ```bash
   docker compose -f infra/selfhost/docker-compose.yml --profile demo up -d
   ```

4. Open http://localhost:3000/demo and select **Enter the demo**.

To start the stack without the demo workspaces, remove `--profile demo` from the command.

## Install on a computer with no internet

1. On a computer with an internet connection, make the bundle:

   ```bash
   ./infra/selfhost/bundle.sh
   ```

   The script writes `dist/switchyard-selfhost-<version>.tar.gz`. The archive has the images, the Compose file, the settings template, the setup script and this guide. Add `--with-ollama` to put the Ollama image in the archive too.

2. Move the archive to the other computer.
3. Extract the archive and go into the folder:

   ```bash
   tar -xzf switchyard-selfhost-<version>.tar.gz && cd switchyard-selfhost-<version>
   ```

4. Load the images and make the secrets:

   ```bash
   ./setup.sh
   ```

5. Start the stack:

   ```bash
   docker compose --profile demo up -d
   ```

In the bundle folder, you do not use `-f infra/selfhost/docker-compose.yml` in the commands of this guide.

## Settings

The settings are in `infra/selfhost/.env`. After a change, run the `up -d` command again.

| Variable | Value |
| --- | --- |
| `POSTGRES_PASSWORD` | The database password. `setup.sh` makes it. Do not change it after the first start. |
| `AUTH_SECRET` | The secret for the sign-in sessions. `setup.sh` makes it. |
| `KEYVAULT_PUBLIC_KEY` | The web app seals model keys with this key. `setup.sh` makes it. |
| `KEYVAULT_PRIVATE_KEY` | Only the worker gets this key. It opens the sealed model keys. `setup.sh` makes it. |
| `SWITCHYARD_PORT` | The port of the web app on the computer. Default `3000`. |
| `SWITCHYARD_BIND` | The address that the port listens on. Default `0.0.0.0`. Set `127.0.0.1` when a reverse proxy is on the same computer. |
| `WORKER_CONCURRENCY` | The number of runs that the worker does at the same time. Default `4`. |
| `SWITCHYARD_ALLOW_PRIVATE_HOSTS` | `1` lets the worker call private and loopback addresses, for example a model server on your network. Default `1`. Set it to empty if the worker must call only public addresses. |
| `SWITCHYARD_WEB_IMAGE`, `SWITCHYARD_WORKER_IMAGE` | The image names. Change them when you get the images from your own registry. |
| `OLLAMA_IMAGE` | The image of the optional model server. |
| `SWITCHYARD_DEMO_AUTH` | `1` makes the shared demo account available at `/demo`. Leave it empty to turn the demo off. |
| `DEMO_USER_EMAIL` | The demo user. The `seed` service makes `demo@switchyard.dev`. |
| `AUTH_ALLOWED_EMAILS` | A comma list of the emails that can sign in. Optional. |
| `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET` | OAuth sign-in. These providers need an internet connection. |
| `AUTH_RESEND_KEY`, `EMAIL_FROM` | Email code sign-in. Resend needs an internet connection. |

Keep a copy of `.env` in a safe location. If you lose `KEYVAULT_PRIVATE_KEY`, the worker cannot open the model keys that the teams saved, and the teams must add the keys again.

## Sign-in

With no internet connection, the demo account is the only sign-in that works. All the users then share one account. Set `SWITCHYARD_DEMO_AUTH=1` and start the stack with `--profile demo`.

With an internet connection, you can also use GitHub, Google or an email code. See [Sign-in](deployment.md#sign-in). In the OAuth app, set the callback URL to `http://<your-host>:3000/api/auth/callback/github` or `.../callback/google`.

## Models

The simulated provider needs no network and no key. Each workflow runs with it by default.

### Ollama

1. Start the stack with the `ollama` profile:

   ```bash
   docker compose -f infra/selfhost/docker-compose.yml --profile ollama up -d
   ```

2. Get a model. This step needs an internet connection:

   ```bash
   docker compose -f infra/selfhost/docker-compose.yml exec ollama ollama pull llama3.3
   ```

3. In Switchyard, open **Model keys** and add a key:
   - Provider: **Ollama**
   - API key: any value
   - Model: `llama3.3`
   - Base URL: `http://ollama:11434/v1`
4. On an agent node, select the key.

On a computer with no internet, Ollama cannot download a model. Download the model on a connected computer, then copy the contents of the `ollama-data` volume to the other computer.

### Other local model servers

The **Custom (OpenAI-compatible)** provider reaches each server that has the OpenAI chat completions API, for example vLLM, LM Studio or llama.cpp. The worker makes the requests, so the worker container must be able to reach the base URL.

- In a base URL, `localhost` is the worker container, not your computer.
- For a server on the same computer as Docker, use `http://host.docker.internal:<port>/v1`.
- For a server on your network, use its host name or its address.

### Cloud providers

Anthropic, OpenAI, Google Gemini and the other cloud providers work when the worker has an internet connection.

## Connectors

The **Connectors** page holds connections, custom tools and MCP servers. An HTTP request node, a custom tool and an MCP server can call an API on your network. The worker makes the requests, so the worker container must be able to reach the address.

The worker calls private addresses only when `SWITCHYARD_ALLOW_PRIVATE_HOSTS=1`. This is the default in this package. With this setting, the worker also sends the secret of a connection on HTTP. Without it, the worker sends a secret only on HTTPS.

A person who can change a workflow can make the worker send a request to each address that the worker can reach. If persons that you do not trust can sign in, set `SWITCHYARD_ALLOW_PRIVATE_HOSTS` to empty. Ollama and other local model servers on a private address do not work then.

The demo account cannot use the connectors, because each person who opens `/demo` can change the demo workspace. Sign in with your own account to use them.

## What needs the internet

| Function | Internet |
| --- | --- |
| The canvas, runs, approvals, schedules, webhooks | No |
| The simulated provider | No |
| Ollama and other local model servers | No, after the model is on the computer |
| Demo sign-in | No |
| GitHub, Google and email code sign-in | Yes |
| Cloud model providers | Yes |
| Connectors to an API on your network | No |
| Connectors to an API on the internet | Yes |

The web app has its fonts in the image. The images turn off the Next.js telemetry. The web app and the worker make no other requests to the internet.

## HTTPS

The web app speaks HTTP. For HTTPS, put a reverse proxy with your certificate before the web app, and set `SWITCHYARD_BIND=127.0.0.1`. The proxy must send the `Host` and `X-Forwarded-Proto` headers. Do not let the proxy buffer the responses of `/api/runs/*/events`, because this route streams the run events.

## Operate the stack

Show the state of the services:

```bash
docker compose -f infra/selfhost/docker-compose.yml ps
```

Show the logs:

```bash
docker compose -f infra/selfhost/docker-compose.yml logs -f web worker
```

Stop the stack. The data stays in the volumes:

```bash
docker compose -f infra/selfhost/docker-compose.yml down
```

Make a backup of the database:

```bash
docker compose -f infra/selfhost/docker-compose.yml exec -T postgres pg_dump -U switchyard --clean --if-exists switchyard > switchyard-backup.sql
```

Restore a backup:

1. Start the stack, so that the migrations make the roles and the tables.
2. Stop the web app and the worker:

   ```bash
   docker compose -f infra/selfhost/docker-compose.yml stop web worker
   ```

3. Load the backup. The backup replaces the tables and their data:

   ```bash
   docker compose -f infra/selfhost/docker-compose.yml exec -T postgres psql -U switchyard -v ON_ERROR_STOP=1 -q switchyard < switchyard-backup.sql
   ```

4. Start the stack again:

   ```bash
   docker compose -f infra/selfhost/docker-compose.yml up -d
   ```

## Update

1. Make a backup of the database.
2. Get the new source and build the images:

   ```bash
   ./infra/selfhost/build.sh
   ```

   On a computer with no internet, make a new bundle on a connected computer, extract it, copy your `.env` into the new folder and run `./setup.sh`.

3. Start the stack again:

   ```bash
   docker compose -f infra/selfhost/docker-compose.yml up -d
   ```

The `migrate` service applies the new migrations before the worker and the web app start.

## Build behind a proxy

`build.sh` passes the `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY` variables to the build. If your proxy uses its own certificate authority, set `SWITCHYARD_CA_BUNDLE` to the path of the certificate file:

```bash
SWITCHYARD_CA_BUNDLE=/path/to/ca-bundle.crt ./infra/selfhost/build.sh
```

The build uses the file as a build secret. The file does not go into the images.
