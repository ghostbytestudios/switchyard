-- Row-level security.
--
-- Application code never queries tenant data as the table owner. Every
-- tenant-scoped transaction runs:
--
--   set local role switchyard_app;
--   select set_config('app.tenant_id', '<tenant uuid>', true);
--
-- (backend/db/src/client.ts, withTenant). switchyard_app is not the owner and
-- has no BYPASSRLS, so the policies below apply. Without app.tenant_id set,
-- current_setting(..., true) is NULL and every policy matches no rows.
--
-- The owner connection is used only for migrations, seeding, session lookup
-- and the job queue.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'switchyard_app') then
    create role switchyard_app nologin;
  end if;
end
$$;

grant switchyard_app to current_user;
grant usage on schema public to switchyard_app;

create function app_tenant() returns uuid
  language sql stable
  as $$ select nullif(current_setting('app.tenant_id', true), '')::uuid $$;

grant execute on function app_tenant() to switchyard_app;

-- Tables keyed by tenant_id.
do $$
declare t text;
begin
  foreach t in array array[
    'memberships', 'workflows', 'workflow_versions', 'runs', 'run_events',
    'approvals', 'variables', 'provider_keys', 'api_keys', 'audit_log'
  ]
  loop
    execute format('alter table %I enable row level security', t);
    execute format(
      'create policy tenant_isolation on %I using (tenant_id = app_tenant()) with check (tenant_id = app_tenant())',
      t
    );
    execute format('grant select, insert, update, delete on %I to switchyard_app', t);
  end loop;
end
$$;

alter table tenants enable row level security;
create policy tenant_self on tenants using (id = app_tenant()) with check (id = app_tenant());
grant select, update on tenants to switchyard_app;

-- Users are global; a tenant sees only its own members.
alter table users enable row level security;
create policy users_in_tenant on users for select using (
  exists (select 1 from memberships m where m.user_id = users.id and m.tenant_id = app_tenant())
);
grant select on users to switchyard_app;

-- The app may enqueue jobs for its own tenant but never read or claim them.
grant insert on jobs to switchyard_app;
grant usage on all sequences in schema public to switchyard_app;

-- Provider keys: the app may store and list them, but the sealed blob is only
-- opened by the worker, which holds the private key.
