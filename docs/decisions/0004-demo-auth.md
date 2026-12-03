# 0004. Demo sign-in until real auth

**Status:** accepted, temporary

## Context
The interesting parts are tenancy, roles and the run engine. A full auth integration would delay those and add a third-party dependency to the demo.

## Decision
The server acts as `DEMO_USER_EMAIL`. An httpOnly cookie (`sy_ws`) picks the active workspace, and membership is checked on every request, so roles and row-level security behave exactly as they would with real users.

## Consequences
Anyone with the URL is the demo user, which is fine for a portfolio demo. Real auth (Auth.js or a hosted provider) replaces `getSession` in `frontend/src/lib/server.ts` and nothing else.
