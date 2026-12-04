# Deployment on free tiers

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
| `WORKER_URL` | The URL that the web tier uses to start the worker. Production: the Render URL. Set it after the worker deploys. | Yes | No |
| `SWITCHYARD_DEMO_AUTH` | `1` to make the demo available at `/demo`. Real sign-in still works next to it. Leave it empty to turn the demo off. | Yes | No |
| `DEMO_USER_EMAIL` | The demo user, `demo@switchyard.dev`. Needs `SWITCHYARD_DEMO_AUTH=1`. See [ADR 0004](decisions/0004-demo-auth.md). | Yes | No |
| `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET` | The GitHub OAuth app values. For OAuth sign-in. | Yes | No |
| `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET` | The Google OAuth client values. For OAuth sign-in. | Yes | No |
| `AUTH_RESEND_KEY` | The Resend API key. For email code sign-in. | Yes | No |
| `EMAIL_FROM` | The from address for the sign-in email, such as `Switchyard <login@your-domain>`. Needs `AUTH_RESEND_KEY`. Default `onboarding@resend.dev`. | No | No |
| `AUTH_ALLOWED_EMAILS` | A comma list of the emails that can sign in. Optional. | Yes | No |

Set these variables in the settings of each service. Do not write them in `netlify.toml` or `render.yaml`.

### Sign-in

The web tier gives users these ways to sign in. You can turn on more than one at the same time.

- **OAuth.** Set `AUTH_SECRET`. Then set `AUTH_GITHUB_ID` and `AUTH_GITHUB_SECRET`, or `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET`, or both. In the OAuth app, set the callback URL to `https://<your-site>.netlify.app/api/auth/callback/github` or `.../callback/google`. The app reads the site host, so you do not set a URL variable.
- **Email code.** Set `AUTH_SECRET` and `AUTH_RESEND_KEY`. The sign-in page shows an email field. The user gets a 6-digit code by email and types it in. Set `EMAIL_FROM` to a verified Resend address. Resend sends only to your own address until you verify a domain.
- **Demo.** Set `SWITCHYARD_DEMO_AUTH=1` and `DEMO_USER_EMAIL`. Visitors open the shared demo workspace at `/demo`. They do not need an account. The demo runs next to real sign-in.

Use `AUTH_ALLOWED_EMAILS` to limit who can sign in with OAuth or email.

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

`.github/workflows/ci.yml` has these jobs:

1. **check** (Node). Makes a new key pair, runs the type check, runs the migrations and the seed on a Postgres service container, runs the unit tests and the integration tests, and runs the production build.
2. **rust.** Runs `cargo fmt`, `cargo clippy` and `cargo test` for each Rust crate.
3. **worker-rs.** Runs the migrations and the seed on a Postgres service container, then runs the worker tests against that database.
4. **engine-rs-schema.** Checks that the generated Rust engine types, the schema and the test vectors are up to date.
