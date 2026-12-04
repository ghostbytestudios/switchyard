create table if not exists mcp_servers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  name text not null check (name ~ '^[a-z][a-z0-9_]{0,39}$'),
  url text not null,
  connection_id uuid references connections(id) on delete set null,
  status text not null default 'pending' check (status in ('pending', 'syncing', 'ready', 'failed')),
  protocol text check (protocol in ('modern', 'legacy')),
  tools jsonb not null default '[]',
  last_error text,
  synced_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, name)
);
create index if not exists mcp_servers_status_idx on mcp_servers (status) where status in ('pending', 'syncing');

alter table mcp_servers enable row level security;
drop policy if exists tenant_isolation on mcp_servers;
create policy tenant_isolation on mcp_servers using (tenant_id = app_tenant()) with check (tenant_id = app_tenant());
grant select, insert, update, delete on mcp_servers to switchyard_app;
