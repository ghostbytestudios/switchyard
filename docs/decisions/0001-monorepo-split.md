# 0001. Split the repo by frontend, backend, infra, docs and shared

**Status:** accepted

## Context
The project should be easy to read for a reviewer opening it cold, and the web tier and worker deploy to different hosts.

## Decision
One npm-workspaces repo with top-level `frontend/`, `backend/` (engine, api, db, keyvault, worker), `infra/`, `docs/` and `shared/`. Packages export TypeScript source; Next.js transpiles them and the worker runs them with `tsx`, so there is no package build step. Deploy configs live where each platform reads them (`frontend/netlify.toml`, `infra/render/render.yaml`).

## Consequences
The engine has no I/O and can be tested alone. Route handlers stay thin because use cases live in `backend/api`. One lockfile covers both deploys.
