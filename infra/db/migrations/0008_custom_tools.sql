create table if not exists custom_tools (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  name text not null check (name ~ '^[a-z][a-z0-9_]{0,39}(\.[a-z][a-z0-9_]{0,39})?$'),
  description text not null,
  parameters jsonb not null,
  method text not null check (method in ('GET', 'POST', 'PUT', 'PATCH', 'DELETE')),
  url text not null,
  headers jsonb not null default '{}',
  body text not null default '',
  connection_id uuid references connections(id) on delete set null,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, name)
);

alter table custom_tools enable row level security;
drop policy if exists tenant_isolation on custom_tools;
create policy tenant_isolation on custom_tools using (tenant_id = app_tenant()) with check (tenant_id = app_tenant());
grant select, insert, update, delete on custom_tools to switchyard_app;
