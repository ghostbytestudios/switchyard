# 0001. Split the repo into frontend, backend, infra, docs and shared

**Status:** accepted

## Context

A reviewer must understand the project quickly. The web tier and the worker deploy to different hosts.

## Decision

Use one repo with npm workspaces. The top-level folders are:

| Folder | Contents |
| --- | --- |
| `frontend/` | The Next.js app |
| `backend/` | The engine, api, db, keyvault and worker packages |
| `infra/` | Migrations and deploy files |
| `docs/` | Documentation and decision records |
| `shared/` | Types and schemas for the frontend and the backend |

The packages export TypeScript source. Next.js transpiles the source, and the worker runs it with `tsx`. Thus the packages do not have a build step.

Each deploy file is in the location that its platform reads: `frontend/netlify.toml` and `infra/render/render.yaml`.

## Consequences

- The engine has no I/O. You can test it alone.
- The route handlers are small, because the use cases are in `backend/api`.
- One lockfile is the source for the two deploys.
