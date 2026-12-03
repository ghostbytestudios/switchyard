# 0005. Tenant isolation with row-level security and SET ROLE

**Status:** accepted

## Context

A `tenant_id` filter in application code is not safe. If one query does not have the `where` clause, the query shows data from a different workspace.

Neon gives one owner role for each database. Row-level security (RLS) does not apply to the table owner, unless the table forces it.

## Decision

- Make a role that is not the owner: `switchyard_app`. Give it grants on the tenant tables.
- Add `tenant_isolation` policies that use `app_tenant()`.
- In each tenant transaction, run `set local role switchyard_app` and set `app.tenant_id` with `set local`.
- Use the owner connection only for migrations, seeding, session lookup and the queue.

## Consequences

- A query without a tenant gives no rows. It does not give all rows.
- `set local` keeps the two settings in the transaction. Thus a pooled connection does not keep a tenant for the next transaction.
- The integration tests show that a workspace cannot read or write the rows of a different workspace.
