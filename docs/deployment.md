# Deployment on free tiers

| Part | Service | Notes |
| --- | --- | --- |
| Web and API | Netlify | Next.js runtime. The configuration is in `frontend/netlify.toml`. |
| Worker | Render, free web service | The worker stops after 15 minutes with no requests. The builder starts it again. |
| Database | Neon, free plan | Postgres 17, pooled connection string |

## Environment variables

For local development, copy `.env.example` to `.env`. Do not commit `.env`.

| Variable | Value | Netlify | Render |
| --- | --- | --- | --- |
| `DATABASE_URL` | Local: the Docker Postgres URL in `.env.example`. Production: the pooled Neon URL with `?sslmode=require`. | Yes | Yes |
| `KEYVAULT_PUBLIC_KEY` | The public key from `npm run keys:generate` | Yes | Yes |
| `KEYVAULT_PRIVATE_KEY` | The private key from `npm run keys:generate` | **No** | Yes |
| `WORKER_URL` | The URL that the web tier uses to start the worker. Production: the Render URL. | Yes | No |
| `DEMO_USER_EMAIL` | The demo user, `demo@switchyard.dev`. See [ADR 0004](decisions/0004-demo-auth.md). | Yes | No |

Set these variables in the settings of each service. Do not write them in `netlify.toml` or `render.yaml`.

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

The migration installs the pg-boss schema and makes the queues. It also makes the `switchyard_app` role and grants it to the Neon owner role. Thus `set local role` works. The Neon owner role has `CREATEROLE`, so you do not do other steps. Do not give `switchyard_app` the `BYPASSRLS` attribute.

Use the pooled string for Netlify and Render.

## 3. Render (worker)

1. In Render, select **New**, then **Blueprint**.
2. Select the repo.
3. Set the blueprint file path to `infra/render/render.yaml`.
4. Type the values for `DATABASE_URL`, `KEYVAULT_PUBLIC_KEY` and `KEYVAULT_PRIVATE_KEY`.
5. Record the service URL, for example `https://switchyard-worker.onrender.com`.

A free web service stops when it gets no requests. When you open the builder, the builder calls `/api/worker/wake`. This route sends a request to `/health` on the worker. The pill shows "Engine warming up" until the worker answers. This usually takes less than one minute. While the worker is stopped, the jobs stay in Postgres. The worker does the jobs when it starts again.

Schedules send jobs only while the worker runs. When the worker starts again, it sends one job for the last missed time of each schedule.

## 4. Netlify (web)

1. Import the repo.
2. Keep **Base directory** empty. Then npm finds the workspaces from the repo root.
3. Set **Package directory** to `frontend`.
4. Set the environment variables for Netlify from the table above.
5. Deploy.

The run events stream from a function for approximately 20 seconds at a time. This time is less than the Netlify function limits.

## CI

`.github/workflows/ci.yml` does these steps:

1. Makes a new key pair for the CI run.
2. Runs the type check.
3. Runs the migrations and the seed on a Postgres service container.
4. Runs the unit tests and the integration tests.
5. Runs the production build.
