# Deployment on free tiers

To run Switchyard on your own computer or server with Docker, see [Self-hosting](self-hosting.md).

| Part | Service | Notes |
| --- | --- | --- |
| Web and API | Netlify | Next.js runtime. The configuration is in `netlify.toml` at the repository root. |
| Worker | Render, free web service (Rust) | The worker stops after 15 minutes with no requests. The builder starts it again. |
| Database | Neon, free plan | Postgres 17, pooled connection string |

## Environment variables

For local development, copy `.env.example` to `.env`. Do not commit `.env`.

| Variable | Value | Netlify | Render |
| --- | --- | --- | --- |
| `DATABASE_URL` | Local: the Docker Postgres URL in `.env.example`. Production: the pooled Neon URL with `?sslmode=require`. | Yes | Yes |
| `AUTH_SECRET` | A random secret for Auth.js. Make it with `openssl rand -base64 32`. | Yes | No |
| `KEYVAULT_PUBLIC_KEY` | The public key from `npm run keys:generate` | Yes | **No** |
| `KEYVAULT_PRIVATE_KEY` | The private key from `npm run keys:generate`. Only the worker opens sealed keys. | **No** | Yes |
| `WORKER_CONCURRENCY` | The number of runs the worker does at the same time. Optional, default 4. | No | Yes |
| `API_WAIT_MAX_SECONDS` | The maximum time that a request to the REST API waits for a run. Optional, default 20. Keep it less than the function time limit of the host. | Yes | No |
| `WORKER_URL` | The URL that the web tier uses to start the worker. Production: the Render URL. Set it after the worker deploys. | Yes | No |
| `SWITCHYARD_ALLOW_PRIVATE_HOSTS` | `1` to let the worker call private, loopback and link-local addresses. Use it only when a model server or an API is on the same private network as the worker. Leave it empty in production. | No | Yes |
| `CODE_RUNNER_URL`, `CODE_RUNNER_TOKEN` | The address and the token of the code runner. Leave them empty in the hosted setup. The hosted setup has no code runner, so code nodes are available only in the self-host package. | No | No |
| `SWITCHYARD_DEMO_AUTH` | `1` to make the demo available at `/demo`. Real sign-in still works next to it. Leave it empty to turn the demo off. | Yes | No |
| `DEMO_USER_EMAIL` | The demo user, `demo@switchyard.dev`. Needs `SWITCHYARD_DEMO_AUTH=1`. | Yes | No |
| `SWITCHYARD_DEMO_EXTERNAL` | `1` to let the demo workspaces use connections, HTTP requests, custom tools and MCP servers. Use it for local development only. Leave it empty in production, because each visitor can change the demo workspace. | Yes | Yes |
| `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET` | The GitHub OAuth app values. For OAuth sign-in. | Yes | No |
| `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET` | The Google OAuth client values. For OAuth sign-in. | Yes | No |
| `AUTH_RESEND_KEY` | The Resend API key. For email code sign-in. | Yes | No |
| `EMAIL_FROM` | The from address for the sign-in email, such as `Switchyard <login@your-domain>`. Needs `AUTH_RESEND_KEY`. Default `onboarding@resend.dev`. | No | No |
| `AUTH_ALLOWED_EMAILS` | A comma list of the emails that can sign in. Optional. | Yes | No |
| `AUTH_LOCAL` | `1` turns on sign-in with an email and a password. | Yes | No |
| `AUTH_LOCAL_SIGNUP` | `1` lets a person make a local account on the sign-in page. Needs `AUTH_LOCAL=1`. | Yes | No |
| `AUTH_OIDC_ISSUER`, `AUTH_OIDC_ID`, `AUTH_OIDC_SECRET` | The values of an OpenID Connect client. For sign-in with your identity provider. | Yes | No |
| `AUTH_OIDC_NAME` | The name on the OIDC sign-in button. Optional. | Yes | No |

Set these variables in the settings of each service. Do not write them in `netlify.toml` or `render.yaml`.

### Sign-in

The web tier gives users these ways to sign in. You can turn on more than one at the same time.

- **OAuth.** Set `AUTH_SECRET`. Then set `AUTH_GITHUB_ID` and `AUTH_GITHUB_SECRET`, or `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET`, or both. In the OAuth app, set the callback URL to `https://<your-site>.netlify.app/api/auth/callback/github` or `.../callback/google`. The app reads the site host, so you do not set a URL variable.
- **Email code.** Set `AUTH_SECRET` and `AUTH_RESEND_KEY`. The sign-in page shows an email field. The user gets a 6-digit code by email and types it in. Set `EMAIL_FROM` to a verified Resend address. Resend sends only to your own address until you verify a domain.
- **Local accounts.** Set `AUTH_SECRET` and `AUTH_LOCAL=1`. Users sign in with an email and a password. Set `AUTH_LOCAL_SIGNUP=1` to let a person make an account on the sign-in page. To make an account or set a new password yourself, run `npm run user -- set-password <email>`. See [Self-hosting](self-hosting.md#local-accounts).
- **OpenID Connect.** Set `AUTH_SECRET`, `AUTH_OIDC_ISSUER`, `AUTH_OIDC_ID` and `AUTH_OIDC_SECRET`. In the identity provider, set the redirect URI to `https://<your-site>/api/auth/callback/oidc`. See [Self-hosting](self-hosting.md#openid-connect).
- **Demo.** Set `SWITCHYARD_DEMO_AUTH=1` and `DEMO_USER_EMAIL`. Visitors open the shared demo workspace at `/demo`. They do not need an account. The demo runs next to real sign-in. The simulated model, fault injection, the sample tools and the templates are available only in a workspace that has `tenants.demo = true`. The seed sets this value for its two workspaces. If `DEMO_USER_EMAIL` is a user that the seed did not make, set the column to `true` for the workspaces of that user.

Use `AUTH_ALLOWED_EMAILS` to limit who can sign in with OAuth, OIDC, an email code or a local account.

## 1. Keys

```bash
npm run keys:generate
```

1. Put the **public** key in Netlify and in Render.
2. Put the **private** key in Render only.

## 2. Neon

1. Make a project.
2. Copy the **direct** connection string and the **pooled** connection string. The pooled string has `-pooler` in the host name. The two strings must have `?sslmode=require`.
3. Run the migrations and the seed from your computer with the direct string:

```bash
DATABASE_URL='<neon direct url>' npm run db:migrate && DATABASE_URL='<neon direct url>' npm run db:seed
```

The migrations make the job queue, the schedules table and the other tables. They also make the `switchyard_app` role and grant it to the Neon owner role. Thus `set local role` works. The Neon owner role has `CREATEROLE`, so you do not do other steps. Do not give `switchyard_app` the `BYPASSRLS` attribute.

Use the pooled string for Netlify and Render.

After the first setup, the deploy pipeline applies new migrations when the `NEON_DATABASE_URL` secret is set. See [Deploy pipeline](#deploy-pipeline).

## 3. Render (worker)

1. In Render, select **New**, then **Blueprint**.
2. Select the repo.
3. Set the blueprint file path to `infra/render/render.yaml`.
4. Type the values for `DATABASE_URL` and `KEYVAULT_PRIVATE_KEY`.
5. Record the service URL, for example `https://switchyard-worker.onrender.com`.

A free web service stops when it gets no requests. When you open the builder, the builder calls `/api/worker/wake`. This route sends a request to `/health` on the worker. The pill shows "Engine warming up" until the worker answers. This usually takes less than one minute. While the worker is stopped, the jobs stay in Postgres. The worker does the jobs when it starts again.

Schedules start runs only while the worker runs. When the worker starts again, it starts one run for the last missed time of each schedule, not one run for each missed time.

## 4. Netlify (web)

1. Import the repo.
2. Keep **Base directory** empty. Then npm finds the workspaces from the repo root.
3. Keep the build command and the publish directory as the repo gives them. The root `netlify.toml` sets the build command, the publish directory `frontend/.next` and the Next.js plugin. You do not set a package directory.
4. Set the environment variables for Netlify from the table above.
5. Deploy.

The run events stream from a function for approximately 20 seconds at a time. This time is less than the Netlify function limits.

Netlify scans the repository and the build output for secrets. The root `netlify.toml` tells the scan to skip the keyvault test vectors and the backend test files. These files hold example API keys and deterministic test keys, not real secrets. It also skips the `DEMO_USER_EMAIL` and `SWITCHYARD_DEMO_AUTH` keys, because their values are example values that the source files also contain. The scan still checks the real secrets, such as `DATABASE_URL`, `AUTH_SECRET` and the key vault keys.

## CI

`.github/workflows/ci.yml` runs on each pull request, on each push to `main` and when the merge pipeline starts it.

### Path routing

The **changes** job reads the files that the branch changes and selects the lanes to run. A lane that is not selected does not run. This table shows the lanes:

| Lane | Job | Runs when these paths change |
| --- | --- | --- |
| `node` | **check** | The TypeScript packages, `frontend/`, `e2e/`, `sdk/`, `infra/db/`, the root package files |
| `rust` | **rust** | The Rust crates in `backend/*-rs/` |
| `worker` | **worker-rs** | The Rust crates, `backend/db/`, `infra/db/`, the root package files |
| `schema` | **engine-rs-schema** | `shared/`, `backend/engine/`, `backend/engine-rs/`, the root package files |
| `e2e` | **e2e** | `shared/`, `backend/`, `frontend/`, `e2e/`, `sdk/`, `infra/db/`, the root package files |
| `selfhost` | **selfhost** | `infra/selfhost/`, `backend/runner-rs/`, `.dockerignore` |
| `pipeline` | **pipeline** | `.github/` |

These rules also apply:

- A change in `docs/` or in a `.md` file starts no lane.
- A change in `.github/` starts all the lanes.
- A file that no lane knows starts all the lanes.
- A run on `main` starts all the lanes.

`.github/pipeline.json` has the paths for each lane. `.github/scripts/pipeline/lanes.mjs` has the selection logic.

### Up to date check

The **changes** job first counts the commits on `main` that the branch of the pull request does not have. If the count is more than zero, the branch is stale:

1. No lane runs. The **stale** job and the **gate** job fail in less than one minute.
2. The merge workflow merges `main` into the branch and starts the full checks on the updated branch.

Thus a stale branch does not use the time of a full CI run that the pipeline must then do again. The pipeline does not add the `needs-rework` label for a stale branch.

The check applies only to a CI run that a push to a pull request against `main` starts. It does not apply to these runs:

- A run that the merge workflow or a person starts from the **Actions** page. Such a run always does the full checks.
- A run for a draft pull request, a pull request with the `hold` label or a pull request from a fork. The pipeline does not update these branches.

If the **stale** job fails and the pipeline does not update the branch, select **Update branch** on the pull request. The full checks then start.

### Jobs

1. **changes.** Does the up to date check and selects the lanes.
2. **stale.** Runs only when the branch of a pull request is behind `main`. The job fails with a message. No lane runs.
3. **check** (Node). Makes a new key pair, runs the type check, runs the migrations and the seed on a Postgres service container, runs the unit tests and the integration tests, and runs the production build.
4. **rust.** Runs `cargo fmt`, `cargo clippy` and `cargo test` for each Rust crate.
5. **worker-rs.** Runs the migrations and the seed on a Postgres service container, then runs the worker tests against that database.
6. **engine-rs-schema.** Checks that the generated Rust engine types, the schema and the test vectors are up to date.
7. **e2e.** Builds the worker and the web app, starts them with a Postgres service container and runs the browser tests in `e2e/` with Playwright. If a test fails, the job keeps the Playwright report and the traces as the `e2e-report` artifact for 7 days.
8. **selfhost.** Builds the three self-host images, starts the Compose stack and makes sure that the web app and the worker answer and that the code runner runs code.
9. **pipeline.** Runs the tests of the pipeline scripts in `.github/scripts/pipeline/`.
10. **gate.** Passes only when the **changes** job passes and each other job passes or does not run. The branch protection for `main` uses this job as the one required check.
11. **notify.** Runs only when the merge workflow or a person started the CI run. Starts the merge workflow after the **gate** job.

A new push to a branch stops the CI run that is in progress for that branch.

## Merge pipeline

`.github/workflows/merge.yml` runs after each CI run and after each push to `main`. It looks at all the open pull requests against `main` and does one of these actions for each pull request:

| Condition | Action |
| --- | --- |
| CI stopped because the branch is stale | Merges `main` into the branch and starts the full checks on the branch. If the pipeline cannot update the branch and there is no merge conflict, it starts the full checks on the branch as it is. |
| CI failed | Adds the `needs-rework` label and a comment with links to the failed jobs. A new push starts CI again. |
| The branch has a merge conflict with `main` | Adds the `needs-rework` label and a comment. |
| CI passed and the pull request changes a protected path | Adds the `needs-approval` label and a comment. The owner examines the changes and merges the pull request. The pipeline keeps the branch up to date with `main`. |
| CI passed and the branch is behind `main` | Merges `main` into the branch and starts CI on the branch. Refer to **Branch updates**. |
| CI passed and the branch is up to date | Merges the pull request with a squash merge. Then starts CI on `main`. |

Netlify and Render deploy `main` after each merge. The merge workflow also starts the deploy pipeline.

The pipeline does not merge these pull requests:

- A draft pull request.
- A pull request with the `hold` label.
- A pull request from a fork.

When you remove the `hold` label or mark a draft as ready, the pipeline runs again.

### Protected paths

`.github/pipeline.json` has the list of protected paths. A path that ends with `/` is a directory. The initial list is:

- `.github/`
- `infra/db/migrations/`
- `backend/keyvault/` and `backend/keyvault-rs/`
- `backend/api/src/auth.ts`, `frontend/src/auth.ts`, `frontend/src/app/api/auth/` and `frontend/src/app/login/`

The pipeline keeps the branch of a pull request that needs approval up to date with `main`. Refer to **Branch updates**. You do not have to select **Update branch** before you merge.

### Branch updates

When `main` moves, the open pull requests are behind `main`. The pipeline merges `main` into their branches and starts CI on each updated branch. There are two groups:

- **Automatic pull requests.** These do not change a protected path. The pipeline updates only one branch at a time, and only when no CI run is in progress for a different automatic pull request. Each merge moves `main`, so an update of all the branches at the same time would use CI runs that the pipeline must then do again.
- **Pull requests that need approval.** These change a protected path, so they do not merge by themselves. The pipeline updates all of them in the same run. It does this only when no automatic pull request has a CI run in progress or got an update in that run. If a CI run is in progress on a branch that is behind, the update stops that run and starts a new one.

The pipeline does not update a draft pull request or a pull request with the `hold` label.

If an update has a merge conflict, the pipeline adds the `needs-rework` label and a comment.

GitHub makes a second CI run for each update by the pipeline. That run does not start. It waits for an approval, and the pull request shows a prompt to approve it. The pipeline does not use that run, because the CI run that the pipeline starts gives the result. The next run of the pipeline removes the run that waits. Do not approve that run. An approval stops the CI run of the pipeline and starts the same checks again.

After you merge a pull request, the other pull requests that need approval get the update immediately. Their CI runs take some minutes. Thus a second merge is possible only after CI passes on the updated branch.

### Branch protection

Set these rules for `main` in the repository settings:

1. Require status checks to pass before merging, with `gate` as the required check.
2. Require branches to be up to date before merging.

The merge workflow uses the token that GitHub Actions supplies. GitHub does not start workflows for events that this token causes. Thus the workflow starts CI and the deploy pipeline itself after it merges a pull request, and starts CI after it updates a branch. For the same reason, a CI run that the merge workflow starts has a last job, **notify**, that starts the merge workflow again. The merge workflow reads the result of the **gate** job, so it does not wait for the **notify** job.

If GitHub gives a server error for a read, the merge workflow does the read again. It stops after four attempts.

To run the pipeline by hand, open **Actions**, select **Merge**, then select **Run workflow**.

## Release

`.github/workflows/release.yml` publishes the self-host images. It runs when you push a tag that starts with `v`:

```bash
git tag v0.1.0 && git push origin v0.1.0
```

The workflow does these steps in sequence:

1. Builds the web image, the worker image and the code runner image with `infra/selfhost/build.sh`.
2. Starts the Compose stack with the new images and runs `infra/selfhost/smoke.sh`. If the stack does not answer, the workflow stops and publishes nothing.
3. Makes the bundle for a computer with no internet.
4. Pushes the images to the GitHub Container Registry as `ghcr.io/<owner>/switchyard-web`, `ghcr.io/<owner>/switchyard-worker` and `ghcr.io/<owner>/switchyard-runner`, with the tag as the version and with `latest`.
5. Makes a GitHub release for the tag, if it is not there, and attaches the bundle.

The workflow uses the token that GitHub Actions supplies. You do not set a secret.

GitHub makes a new package private. After the first release, open each of the two packages on GitHub, select **Package settings** and change the visibility to public. Then people can get the images without a sign-in.

To test the workflow without a release, open **Actions**, select **Release**, then select **Run workflow**. This run builds the images, does the smoke test and keeps the bundle as an artifact for 7 days. It pushes no images.

For the install procedure, see [Self-hosting](self-hosting.md).

## Deploy pipeline

`.github/workflows/deploy.yml` runs after each change to `main`. A push to `main` starts it. The merge workflow starts it after an automatic merge. It does these steps in sequence:

1. **Migrations.** Applies the SQL migrations to the production database with `npm run db:migrate`.
2. **Worker.** Finds the Render deploy for the commit and waits until it is live. If Render did not start a deploy and a worker path changed, the pipeline starts the deploy. If no worker path changed, the pipeline skips this step.
3. **Web.** Finds the Netlify production deploy for the commit and waits until it is ready. If Netlify did not publish the deploy, the pipeline publishes it.
4. **Smoke test.** Requests `/login` and `/demo` on the live site and `/health` on the worker. Each request must give status 200 in 4 minutes.
5. **Rollback.** If a step fails, the pipeline publishes the previous Netlify deploy again and rolls the worker back to the previous Render deploy. Then it opens an issue with the `deploy-failed` label and the cause.

The pipeline does not roll back migrations. Write each migration so that the previous version of the code can use the new schema.

If a newer commit is on `main` before the pipeline publishes a deploy, the pipeline stops and the run of the newer commit continues.

### Secrets

Set these secrets in the repository settings, in **Secrets and variables**, then **Actions**. A step runs only when its secrets are set. With no secrets, the workflow does nothing, and Netlify and Render deploy as before.

| Secret | Value | Used by |
| --- | --- | --- |
| `NEON_DATABASE_URL` | The **direct** Neon connection string with `?sslmode=require` | Migrations |
| `NETLIFY_AUTH_TOKEN` | A Netlify personal access token. Make it in **User settings**, **Applications**, **Personal access tokens**. | Web, rollback |
| `NETLIFY_SITE_ID` | The **Project ID** of the Netlify project | Web, rollback |
| `RENDER_API_KEY` | A Render API key. Make it in **Account settings**, **API keys**. | Worker, rollback |
| `RENDER_SERVICE_ID` | The ID of the worker service. It starts with `srv-` and it is in the URL of the service page. | Worker, rollback |

### Deploy only after the migrations

With the default settings, Netlify and Render start to deploy at the same time as the pipeline starts the migrations. To make the deploys wait for the pipeline, do these two steps after the secrets are set and one deploy run passed:

1. In Netlify, open **Deploys**. In the box that shows the published deploy, select **Lock to stop auto publishing**. Netlify continues to build each commit, and the pipeline publishes the deploy after the migrations and the worker deploy.
2. In Render, open the worker service, then **Settings**. In the **Build & Deploy** section, set **Auto-Deploy** to **Off**. The pipeline starts the worker deploy after the migrations. `infra/render/render.yaml` has `autoDeploy: false`, so a Blueprint sync keeps this setting.

When these two settings are on, a deploy occurs only when the pipeline passes its steps.
