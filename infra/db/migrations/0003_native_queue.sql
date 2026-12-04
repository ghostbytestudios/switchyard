alter table jobs enable row level security;
create policy tenant_jobs on jobs
  to switchyard_app
  using (tenant_id = app_tenant())
  with check (tenant_id = app_tenant() and kind = 'run.execute');
grant select, insert on jobs to switchyard_app;

create table workflow_schedules (
  workflow_id uuid primary key references workflows(id) on delete cascade,
  tenant_id uuid not null references tenants(id) on delete cascade,
  cron text not null,
  timezone text not null default 'UTC',
  next_run_at timestamptz,
  updated_at timestamptz not null default now()
);
create index on workflow_schedules (next_run_at);

alter table workflow_schedules enable row level security;
create policy tenant_schedules on workflow_schedules
  to switchyard_app
  using (tenant_id = app_tenant())
  with check (tenant_id = app_tenant());
grant select, insert, update, delete on workflow_schedules to switchyard_app;
