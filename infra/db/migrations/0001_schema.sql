-- Core schema. Every table that holds tenant data carries tenant_id, and
-- 0002_rls.sql locks those tables to the tenant set for the transaction.

create table tenants (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  created_at timestamptz not null default now()
);

create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  name text not null,
  created_at timestamptz not null default now()
);

create table memberships (
  tenant_id uuid not null references tenants(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  role text not null check (role in ('owner', 'editor', 'approver', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (tenant_id, user_id)
);

create table workflows (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  name text not null,
  description text not null default '',
  current_version int not null default 1,
  sample_input jsonb not null default '{"text": ""}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on workflows (tenant_id);

create table workflow_versions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  workflow_id uuid not null references workflows(id) on delete cascade,
  version int not null,
  graph jsonb not null,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (workflow_id, version)
);

create table runs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  workflow_id uuid not null references workflows(id) on delete cascade,
  version_id uuid not null references workflow_versions(id),
  status text not null default 'queued'
    check (status in ('queued', 'running', 'waiting', 'succeeded', 'failed', 'cancelled')),
  input jsonb not null,
  seed int not null,
  chaos jsonb not null,
  snapshot jsonb,
  output jsonb,
  error text,
  tokens int not null default 0,
  cost_usd numeric(12, 6) not null default 0,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index on runs (tenant_id, workflow_id, created_at desc);

create table run_events (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  run_id uuid not null references runs(id) on delete cascade,
  seq int not null,
  type text not null,
  node_id text,
  t int not null,
  body jsonb not null,
  created_at timestamptz not null default now()
);
create index on run_events (run_id, id);

create table approvals (
  run_id uuid not null references runs(id) on delete cascade,
  tenant_id uuid not null references tenants(id) on delete cascade,
  node_id text not null,
  decision text not null check (decision in ('approved', 'rejected')),
  comment text,
  decided_by uuid references users(id),
  decided_at timestamptz not null default now(),
  primary key (run_id, node_id)
);

-- Workspace variables, referenced in node settings as {{ $vars.key }}.
create table variables (
  tenant_id uuid not null references tenants(id) on delete cascade,
  key text not null check (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  value text not null,
  primary key (tenant_id, key)
);

-- Bring-your-own-key model credentials, sealed with backend/keyvault.
create table provider_keys (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  provider text not null check (provider in ('anthropic', 'openai')),
  label text not null,
  sealed jsonb not null,
  masked text not null,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);

-- Workspace API keys for webhook triggers. Only a SHA-256 hash is stored.
create table api_keys (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  name text not null,
  prefix text not null,
  hash text not null unique,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

create table audit_log (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  actor uuid references users(id),
  action text not null,
  target text,
  data jsonb not null default '{}',
  at timestamptz not null default now()
);
create index on audit_log (tenant_id, at desc);

-- Job queue. Claimed with FOR UPDATE SKIP LOCKED (backend/db/src/queue.ts).
create table jobs (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  kind text not null,
  payload jsonb not null,
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'dead')),
  run_at timestamptz not null default now(),
  attempts int not null default 0,
  locked_at timestamptz,
  last_error text,
  created_at timestamptz not null default now()
);
create index jobs_ready on jobs (run_at) where status = 'queued';
