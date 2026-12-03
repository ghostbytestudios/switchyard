# 0009. Sign in with Auth.js and OAuth

**Status:** accepted. This record supersedes [ADR 0004](0004-demo-auth.md).

## Context

The demo cookie makes each visitor the same user. The project now needs real sign-in. The run engine, the tenancy and the roles are the main parts of the project. These parts must not change.

OAuth is a common standard for web applications. A hosted provider gives the sign-in screen, the password storage and the account recovery. Thus the project does not store passwords.

## Decision

- Use Auth.js (NextAuth) with GitHub and Google. Each provider uses OAuth 2 and OpenID Connect.
- Do not store passwords. The provider checks the identity of the user.
- Keep the session in a signed JWT cookie. Do not add an adapter table.
- In the sign-in callback, find or make a user by the verified email. Give a new user a personal workspace with the owner role.
- `getSession` reads the Auth.js session. Then it resolves the active workspace with the `sy_ws` cookie, as before. The session resolves to one tenant.
- Keep row-level security and `withTenant`. The owner connection does the sign-in lookup and the workspace setup. A tenant transaction does the tenant work.
- Keep the demo cookie as a local-development fallback. The flag `SWITCHYARD_DEMO_AUTH` turns it on.
- An optional `AUTH_ALLOWED_EMAILS` list limits who can sign in.

## Consequences

- OAuth here is for user sign-in only. It is separate from the bring-your-own-key for AI providers.
- The email is the identity. Two providers with the same verified email map to one user.
- No new database table is necessary. The `users`, `tenants` and `memberships` tables hold the identity.
- The web tier needs `AUTH_SECRET` and the provider keys. The worker does not sign in users.
- To run real sign-in, make a GitHub OAuth app and a Google OAuth client. Then set the keys. Without the keys, local development uses the demo fallback.
