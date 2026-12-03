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

1. Create a project and copy the **pooled** connection string (it ends in `-pooler` and needs `?sslmode=require`).
2. Run migrations and seed from your machine against it:

```bash
DATABASE_URL='<neon pooled url>' npm run db:migrate && DATABASE_URL='<neon pooled url>' npm run db:seed
```

The migration creates the `switchyard_app` role and grants it to the Neon owner role, which is what lets `set local role` work. Neon's owner role has `CREATEROLE`, so this runs as-is. Don't give `switchyard_app` `BYPASSRLS`.

## 3. Render (worker)

1. New, then Blueprint, then pick the repo and set the blueprint file path to `infra/render/render.yaml`.
2. Fill in `DATABASE_URL`, `KEYVAULT_PUBLIC_KEY` and `KEYVAULT_PRIVATE_KEY` when prompted.
3. Note the service URL, such as `https://switchyard-worker.onrender.com`.

A free web service sleeps when idle. Opening the builder calls `/api/worker/wake`, which pings `/health`; the pill shows "Engine warming up" until it answers (usually under a minute). Jobs queued while it slept are picked up when it wakes.

## 4. Netlify (web)

1. Import the repo. Leave **Base directory** empty and set **Package directory** to `frontend`, so npm workspaces resolve from the root.
2. Environment variables: `DATABASE_URL`, `KEYVAULT_PUBLIC_KEY`, `WORKER_URL` (the Render URL), `DEMO_USER_EMAIL`.
3. Deploy. Run events stream from a function in roughly 20 second windows, well inside Netlify's function limits.

## CI

`.github/workflows/ci.yml` runs typecheck, migrations and seed against a Postgres service container, unit and integration tests, and the production build. It makes a throwaway key pair for each run.
