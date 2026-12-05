create table if not exists webhooks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  workflow_id uuid not null references workflows(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  scheme text not null check (scheme in ('hmac-sha256', 'stripe', 'standard')),
  header text check (header is null or header ~ '^[A-Za-z0-9-]{1,80}$'),
  secret text not null,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

create index if not exists webhooks_tenant_idx on webhooks (tenant_id);

alter table webhooks enable row level security;
drop policy if exists tenant_isolation on webhooks;
create policy tenant_isolation on webhooks using (tenant_id = app_tenant()) with check (tenant_id = app_tenant());
grant select, insert, update, delete on webhooks to switchyard_app;
