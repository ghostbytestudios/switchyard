alter table approvals add column if not exists iteration integer not null default 0;
alter table approvals drop constraint if exists approvals_pkey;
alter table approvals add primary key (run_id, node_id, iteration);
