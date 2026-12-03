# 0005. Tenant isolation with row-level security and SET ROLE

**Status:** accepted

## Context
Filtering by `tenant_id` in application code fails open: one missed `where` leaks another workspace's data. Neon gives one owner role per database, and table owners bypass RLS unless it is forced.

## Decision
A non-owner role, `switchyard_app`, with grants on tenant tables and `tenant_isolation` policies keyed on `app_tenant()`. Each tenant transaction runs `set local role switchyard_app` and sets `app.tenant_id` locally. The owner connection is used only for migrations, seeding, session lookup and the queue.

## Consequences
A query without a tenant returns nothing instead of everything. `set local` scopes both settings to the transaction, so pooled connections can't leak a tenant. Integration tests prove that one workspace can't read or write another's rows.
