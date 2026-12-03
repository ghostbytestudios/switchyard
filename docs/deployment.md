# Deployment (free tiers)

| Piece | Service | Notes |
| --- | --- | --- |
| Web and API | Netlify | Next.js runtime; config in `frontend/netlify.toml` |
| Worker | Render, free web service | Sleeps after 15 idle minutes; the builder wakes it |
| Database | Neon, free plan | Postgres 17, pooled connection string |

## 1. Keys

```bash
npm run keys:generate
```

The **public** key goes to Netlify and Render. The **private** key goes to Render only.

## 2. Neon

1. Create a project.
2. Copy the **direct** connection string and the **pooled** connection string. The pooled string has `-pooler` in the host name. Both strings need `?sslmode=require`.
3. Run the migrations and the seed from your computer. Use the direct string:

```bash
DATABASE_URL='<neon direct url>' npm run db:migrate && DATABASE_URL='<neon direct url>' npm run db:seed
```

The migration installs the pg-boss schema and creates the queues. It also creates the `switchyard_app` role and grants it to the Neon owner role. This lets `set local role` work. The Neon owner role has `CREATEROLE`, so no other step is necessary. Do not give `switchyard_app` the `BYPASSRLS` attribute.

Use the pooled string for Netlify and Render.

## 3. Render (worker)

1. New, then Blueprint, then pick the repo and set the blueprint file path to `infra/render/render.yaml`.
2. Fill in `DATABASE_URL`, `KEYVAULT_PUBLIC_KEY` and `KEYVAULT_PRIVATE_KEY` when prompted.
3. Note the service URL, such as `https://switchyard-worker.onrender.com`.

A free web service stops when it has no requests. When you open the builder, it calls `/api/worker/wake`, which sends a request to `/health`. The pill shows "Engine warming up" until the worker answers. This usually takes less than one minute. The jobs stay in Postgres while the worker stops, and the worker does them when it starts again.

Schedules send jobs only while the worker runs. When the worker starts again, it sends one job for the last missed time of each schedule.

## 4. Netlify (web)

1. Import the repo. Leave **Base directory** empty and set **Package directory** to `frontend`, so npm workspaces resolve from the root.
2. Environment variables: `DATABASE_URL`, `KEYVAULT_PUBLIC_KEY`, `WORKER_URL` (the Render URL), `DEMO_USER_EMAIL`.
3. Deploy. Run events stream from a function in roughly 20 second windows, well inside Netlify's function limits.

## CI

`.github/workflows/ci.yml` runs typecheck, migrations and seed against a Postgres service container, unit and integration tests, and the production build. It makes a throwaway key pair for each run.
