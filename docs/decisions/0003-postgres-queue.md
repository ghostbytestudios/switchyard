# 0003. A small Postgres job queue instead of pg-boss

**Status:** accepted (changes the earlier plan to use pg-boss)

## Context
Jobs are enqueued from Netlify functions, which are short-lived and connect through Neon's pooler. pg-boss expects a long-lived instance that manages its own schema and maintenance, which sits awkwardly in a serverless request.

## Decision
A `jobs` table and under 100 lines in `backend/db/src/queue.ts`: enqueue inside the same transaction as the run row, claim with `FOR UPDATE SKIP LOCKED`, retry with backoff up to `MAX_ATTEMPTS`, mark dead after that, and requeue jobs whose lock went stale.

## Consequences
Enqueue is transactional with the run insert, so there are no orphan runs or jobs. No extra dependency or schema. Polling adds up to a second of latency, which the UI hides. If volume grows, swapping to pg-boss or a hosted queue touches only `queue.ts`.
