# Self-hosting

You can run Switchyard on your own computer or server with Docker. The stack needs no internet connection after the images are on the computer.

## The parts

| Service | Image | Function |
| --- | --- | --- |
| `postgres` | `postgres:17-alpine` | The database. The data is in the `postgres-data` volume. |
| `migrate` | `switchyard-web` | Applies the SQL migrations, then stops. It runs before the worker and the web app each time you start the stack. |
| `worker` | `switchyard-worker` | The Rust worker. It runs the workflows and the schedules. |
| `runner` | `switchyard-runner` | The code runner. It runs the code of code nodes in a container with limits. See [Code nodes](#code-nodes). |
| `web` | `switchyard-web` | The web app and the API, on port 3000. |
| `seed` | `switchyard-web` | Optional. Adds the demo workspaces. Only the `demo` profile starts it. |
| `ollama` | `ollama/ollama` | Optional. A local model server. Only the `ollama` profile starts it. |

The files are in `infra/selfhost/`.

| File | Function |
| --- | --- |
| `docker-compose.yml` | The services |
| `.env.example` | The template for the settings |
| `setup.sh` | Gets the images and writes `.env` with new secrets |
| `build.sh` | Builds the three Switchyard images from the source. `build.sh runner` builds only one image. |
| `bundle.sh` | Makes one archive for a computer with no internet |
| `smoke.sh` | Makes sure that the web app and the worker answer and that the code runner runs code |
| `web.Dockerfile`, `worker.Dockerfile`, `runner.Dockerfile` | The image definitions |
| `wheels/` | Optional. Python wheel files for the code runner on a computer with no internet |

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

3. Start the stack:

   ```bash
   docker compose -f infra/selfhost/docker-compose.yml up -d
   ```

4. Open http://localhost:3000 and select **Create an account**. You get a workspace of your own.

## Install from the published images

Each release has three images in the GitHub Container Registry and one bundle on the release page. The images are for `linux/amd64`. On a computer with a different processor type, install from the source.

| Image | Name |
| --- | --- |
| Web | `ghcr.io/ghostbytestudios/switchyard-web:<version>` |
| Worker | `ghcr.io/ghostbytestudios/switchyard-worker:<version>` |
| Code runner | `ghcr.io/ghostbytestudios/switchyard-runner:<version>` |

To use the images with the source, set the names before you run the setup script. The script gets the images from the registry and does not build them:

```bash
SWITCHYARD_WEB_IMAGE=ghcr.io/ghostbytestudios/switchyard-web:<version> SWITCHYARD_WORKER_IMAGE=ghcr.io/ghostbytestudios/switchyard-worker:<version> SWITCHYARD_RUNNER_IMAGE=ghcr.io/ghostbytestudios/switchyard-runner:<version> ./infra/selfhost/setup.sh
```

Then start the stack as in [Install from the source](#install-from-the-source).

## Install on a computer with no internet

1. On a computer with an internet connection, download `switchyard-selfhost-<version>.tar.gz` from the release page. As an alternative, make the bundle from the source:

   ```bash
   ./infra/selfhost/bundle.sh
   ```

   The script writes `dist/switchyard-selfhost-<version>.tar.gz`. The archive has the images, the Compose file, the settings template, the setup script, this guide and the license. Add `--with-ollama` to put the Ollama image in the archive too.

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
   docker compose up -d
   ```

6. Open http://localhost:3000 and select **Create an account**.

In the bundle folder, you do not use `-f infra/selfhost/docker-compose.yml` in the commands of this guide.

## Settings

The settings are in `infra/selfhost/.env`. After a change, run the `up -d` command again.

| Variable | Value |
| --- | --- |
| `POSTGRES_PASSWORD` | The database password. `setup.sh` makes it. Do not change it after the first start. |
| `AUTH_SECRET` | The secret for the sign-in sessions. It also encrypts the secrets of the signed webhooks. `setup.sh` makes it. If you change it, make the signed webhooks again. |
| `KEYVAULT_PUBLIC_KEY` | The web app seals model keys with this key. `setup.sh` makes it. |
| `KEYVAULT_PRIVATE_KEY` | Only the worker gets this key. It opens the sealed model keys. `setup.sh` makes it. |
| `SWITCHYARD_PORT` | The port of the web app on the computer. Default `3000`. |
| `SWITCHYARD_BIND` | The address that the port listens on. Default `0.0.0.0`. Set `127.0.0.1` when a reverse proxy is on the same computer. |
| `WORKER_CONCURRENCY` | The number of runs that the worker does at the same time. Default `4`. |
| `API_WAIT_MAX_SECONDS` | The maximum time that a request to the REST API waits for a run, up to `300`. Default `120`. See [API](api.md). |
| `SWITCHYARD_ALLOW_PRIVATE_HOSTS` | `1` lets the worker call private and loopback addresses, for example a model server on your network. Default `1`. Set it to empty if the worker must call only public addresses. |
| `CODE_RUNNER_URL` | The address of the code runner. Default `http://runner:8788`. Set it to empty to turn off the code nodes. |
| `CODE_RUNNER_TOKEN` | The token that the worker sends to the code runner. `setup.sh` makes it. The code runner refuses all code if the token is shorter than 16 characters. |
| `RUNNER_SLOTS` | The number of code runs at the same time. Default `4`. |
| `RUNNER_MEMORY` | The memory limit of the `runner` container. Default `2g`. |
| `PIP_INDEX_URL`, `PIP_TRUSTED_HOST`, `PIP_NO_INDEX`, `PIP_FIND_LINKS`, `NPM_CONFIG_REGISTRY` | Where the code runner gets packages. See [Packages with no internet](#packages-with-no-internet). |
| `SWITCHYARD_WEB_IMAGE`, `SWITCHYARD_WORKER_IMAGE`, `SWITCHYARD_RUNNER_IMAGE` | The image names. Change them when you get the images from your own registry. |
| `OLLAMA_IMAGE` | The image of the optional model server. |
| `AUTH_LOCAL` | `1` turns on sign-in with an email and a password. Default `1`. |
| `AUTH_LOCAL_SIGNUP` | `1` lets a person make an account on the sign-in page. Default `1`. |
| `AUTH_ALLOWED_EMAILS` | A comma list of the emails that can sign in or make an account. Optional. |
| `AUTH_OIDC_ISSUER`, `AUTH_OIDC_ID`, `AUTH_OIDC_SECRET` | Sign-in with your OpenID Connect identity provider. |
| `AUTH_OIDC_NAME` | The name on the sign-in button. Default `single sign-on`. |
| `SWITCHYARD_DEMO_AUTH` | `1` makes the shared demo account available at `/demo`. Default empty. |
| `DEMO_USER_EMAIL` | The demo user. The `seed` service makes `demo@switchyard.dev`. |
| `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET` | OAuth sign-in. These providers need an internet connection. |
| `AUTH_RESEND_KEY`, `EMAIL_FROM` | Email code sign-in. Resend needs an internet connection. |

Keep a copy of `.env` in a safe location. If you lose `KEYVAULT_PRIVATE_KEY`, the worker cannot open the model keys that the teams saved, and the teams must add the keys again.

## Sign-in

Two sign-in methods work with no internet connection: local accounts, and OpenID Connect (OIDC) with an identity provider on your network. You can use the two methods at the same time.

### Local accounts

Set `AUTH_LOCAL=1`. The sign-in page then shows an email field and a password field. Switchyard keeps the accounts in its own database.

- A password must have 12 characters or more.
- The database holds a salted scrypt hash of each password, not the password.
- After 5 incorrect passwords one after the other, the account is locked for 15 minutes.

**Let people make their own accounts.** Set `AUTH_LOCAL_SIGNUP=1`. The sign-in page shows **Create an account**. Each new person gets a personal workspace. Switchyard does not send an email to verify the address. Thus use one or more of these controls:

- Set `AUTH_ALLOWED_EMAILS` to the list of the emails that can make an account.
- Set `AUTH_LOCAL_SIGNUP` to empty after your team has accounts.

The sign-in page does not show **Create an account** when OIDC, GitHub, Google or the email code is on. Those methods trust the email that the provider sends. A person must not be able to make a local account with the email of a different person first.

**Make an account as the administrator.** This command makes the account if it is not there, sets a new password and shows the password one time:

```bash
docker compose -f infra/selfhost/docker-compose.yml run --rm migrate node tools/user.mjs set-password ada@example.com "Ada Example"
```

Use the same command when a person forgets a password or when an account is locked. To supply the password yourself, add `-e SWITCHYARD_PASSWORD=<password>` after `run`.

Show the accounts:

```bash
docker compose -f infra/selfhost/docker-compose.yml run --rm migrate node tools/user.mjs list
```

A person cannot change a password in the web app at this time. Use the administrator command.

### OpenID Connect

Use OIDC to sign in with Keycloak, Authentik, Dex, Microsoft Entra ID, Okta or a different provider that has OIDC discovery.

1. In the identity provider, make a client (application) of the confidential type with the authorization code flow.
2. Set the redirect URI to `<your Switchyard URL>/api/auth/callback/oidc`, for example `https://switchyard.example.com/api/auth/callback/oidc`.
3. Make sure that the client gets the `openid`, `email` and `profile` scopes.
4. Put these values in `.env`:

   | Variable | Value |
   | --- | --- |
   | `AUTH_OIDC_ISSUER` | The issuer URL. `<issuer>/.well-known/openid-configuration` must give the discovery document. |
   | `AUTH_OIDC_ID` | The client ID |
   | `AUTH_OIDC_SECRET` | The client secret |
   | `AUTH_OIDC_NAME` | The name on the button, for example `Keycloak` |

5. Start the stack again. The sign-in page shows **Continue with** and the name.

These rules apply:

- The web container and the browser of each user must be able to reach the issuer URL.
- Switchyard finds the account by the email claim. A person with no email claim cannot sign in. If the provider sends `email_verified: false`, Switchyard refuses the sign-in.
- `AUTH_ALLOWED_EMAILS` also limits OIDC sign-in.
- Use only an identity provider that you control. Switchyard trusts the email claim that the provider sends.
- If the identity provider has a certificate from your own certificate authority, give the certificate file to the web container. Make the file `infra/selfhost/ca.override.yml`:

  ```yaml
  services:
    web:
      environment:
        NODE_EXTRA_CA_CERTS: /etc/switchyard/ca.crt
      volumes:
        - /path/to/ca.crt:/etc/switchyard/ca.crt:ro
  ```

  Then add `-f infra/selfhost/ca.override.yml` after the first `-f` option in each `docker compose` command.

### Demo account

Set `SWITCHYARD_DEMO_AUTH=1` and start the stack with `--profile demo`. The `seed` service adds two demo workspaces. Each visitor who opens `/demo` uses the same demo account. Do not use the demo account for real work.

The simulated model, fault injection, the sample tools and the templates are available only in the demo workspaces. The workspace of an account does not have them.

### Methods that need the internet

GitHub, Google and the email code also work when the web container has an internet connection. See [Sign-in](deployment.md#sign-in). In the OAuth app, set the callback URL to `<your Switchyard URL>/api/auth/callback/github` or `.../callback/google`.

## Models

The simulated provider needs no network and no key. It is available only in the demo workspaces. In the workspace of an account, each agent needs a model key. Ollama gives a model with no internet connection.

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

- Keep `SWITCHYARD_ALLOW_PRIVATE_HOSTS=1` in `.env`. Without it, the worker refuses addresses on a private network, and Ollama in the Compose stack is such an address.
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

## Code nodes

A code node runs Python, JavaScript or TypeScript that a person writes in the builder. The `runner` service runs that code. The service has Python 3.12 and Node.js 24. It is a part of this package only. The hosted app has no code runner.

`setup.sh` makes `CODE_RUNNER_TOKEN` and sets `CODE_RUNNER_URL`. Thus code nodes are available after the first start. For the node itself, see [Custom code](architecture.md#custom-code).

### Turn off the code nodes

Set `CODE_RUNNER_URL` to empty in `.env` and run the `up -d` command again. The builder then hides the code node, the API refuses to save a workflow with a code node and the worker refuses to run one. You can also stop the service:

```bash
docker compose -f infra/selfhost/docker-compose.yml stop runner
```

### Security

Code from a person runs on your computer. These are the protections:

- The code runs in the `runner` container, not in the worker. The container has a read-only file system, a small set of capabilities, a process limit and a memory limit (`RUNNER_MEMORY`).
- Each run has its own user that is not root and its own folder. The code runner stops all processes of the run and deletes the folder when the run ends.
- Each run has a time limit and a memory limit from the node.
- The code gets only the secrets that the node names. It does not get `KEYVAULT_PRIVATE_KEY`, the database password or the token of the code runner.
- The `runner` service is only on the `sandbox` network. It cannot reach Postgres or the web app. It has no port on the computer.

These are the limits of the protections:

- The isolation is a container. It is not a virtual machine. A fault in the Linux kernel or in Docker can let code get out of the container. Let only persons that you trust write code.
- The code has a network connection. It can call the internet, your network and the port of the worker. To stop this, add `internal: true` to the `sandbox` network in `docker-compose.yml`. The code runner then also cannot download packages, so use a wheel folder or your own image.
- Code that gets a secret can send it to an address on the network. Give a code node only the secrets that it needs.
- A person with the editor role can add a code node. A person with the viewer role cannot.
- The demo account cannot use code nodes.

### Packages with no internet

The code runner downloads pip and npm packages the first time that a node uses them. The `runner-cache` volume keeps them. On a network with no internet, use one of these methods:

- **A package index on your network.** Set `PIP_INDEX_URL` (and `PIP_TRUSTED_HOST` for an HTTP index) for pip, and `NPM_CONFIG_REGISTRY` for npm.
- **A wheel folder for Python.** Put the wheel files in `infra/selfhost/wheels/`. Set `PIP_NO_INDEX=1` and `PIP_FIND_LINKS=/wheels`. To get the wheels on a connected computer, use `pip download --dest wheels --only-binary=:all: --platform manylinux2014_x86_64 --python-version 3.12 <package>`.
- **Your own image.** Make an image from `switchyard-runner` that has the packages, and set `SWITCHYARD_RUNNER_IMAGE` to its name. This is the only method for npm packages when you have no registry on your network.

Code that uses only the standard library of Python or Node.js needs no packages and no network.

## What needs the internet

| Function | Internet |
| --- | --- |
| The canvas, runs, approvals, schedules, webhooks | No |
| The simulated provider (demo workspaces only) | No |
| Ollama and other local model servers | No, after the model is on the computer |
| Local accounts, OIDC with a provider on your network, demo sign-in | No |
| GitHub, Google and email code sign-in | Yes |
| Cloud model providers | Yes |
| Connectors to an API on your network | No |
| Connectors to an API on the internet | Yes |
| Code nodes with no packages | No |
| Code nodes with pip or npm packages | Yes, the first time, unless you use an index on your network, a wheel folder or your own image |

The web app has its fonts in the image. The images turn off the Next.js telemetry. The web app, the worker and the code runner make no other requests to the internet. Code in a code node can make its own requests.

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
