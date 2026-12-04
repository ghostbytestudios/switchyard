alter table tenants add column if not exists external_access boolean not null default true;

update tenants set external_access = false
where id in (
  select m.tenant_id from memberships m
  join users u on u.id = m.user_id
  where u.email = 'demo@switchyard.dev'
);

create table if not exists connections (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  name text not null check (name ~ '^[a-z][a-z0-9_]{0,39}$'),
  kind text not null check (kind in ('bearer', 'header', 'basic', 'query')),
  host text not null check (host ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$'),
  param text,
  sealed jsonb not null,
  masked text not null,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (tenant_id, name)
);

alter table connections enable row level security;
drop policy if exists tenant_isolation on connections;
create policy tenant_isolation on connections using (tenant_id = app_tenant()) with check (tenant_id = app_tenant());
grant select, insert, update, delete on connections to switchyard_app;
