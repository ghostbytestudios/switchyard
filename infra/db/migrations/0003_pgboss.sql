drop table if exists jobs;

grant usage on schema pgboss to switchyard_app;
grant select on pgboss.queue to switchyard_app;

grant select (id), insert on pgboss.job_common to switchyard_app;
alter table pgboss.job_common enable row level security;
create policy switchyard_tenant_jobs on pgboss.job_common
  to switchyard_app
  using (name = 'run.execute' and data->>'tenantId' = app_tenant()::text)
  with check (name = 'run.execute' and data->>'tenantId' = app_tenant()::text);

grant select, insert, update, delete on pgboss.schedule to switchyard_app;
alter table pgboss.schedule enable row level security;
create policy switchyard_tenant_schedules on pgboss.schedule
  to switchyard_app
  using (name = 'workflow.schedule' and data->>'tenantId' = app_tenant()::text)
  with check (name = 'workflow.schedule' and data->>'tenantId' = app_tenant()::text);
