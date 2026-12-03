# 0004. Demo sign-in until real auth

**Status:** superseded by [ADR 0009](0009-oauth-sign-in.md). The demo cookie stays only as a local-development fallback.

## Context

The important parts of the project are tenancy, roles and the run engine. A full auth integration makes these parts late. It also adds a third-party dependency to the demo.

## Decision

The server acts as the user in `DEMO_USER_EMAIL`. An httpOnly cookie (`sy_ws`) selects the active workspace. The server checks the membership on each request. Thus roles and row-level security work as they do with real users.

## Consequences

- Each person with the URL is the demo user. This is satisfactory for a portfolio demo.
- Real auth, for example Auth.js or a hosted provider, replaces `getSession` in `frontend/src/lib/server.ts`. No other code changes.
