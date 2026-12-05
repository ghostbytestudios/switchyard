alter table tenants add column if not exists demo boolean not null default false;

update tenants set demo = true
where id in (
  select m.tenant_id from memberships m
  join users u on u.id = m.user_id
  where u.email = 'demo@switchyard.dev' and m.role = 'owner'
);
