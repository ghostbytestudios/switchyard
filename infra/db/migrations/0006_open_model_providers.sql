alter table provider_keys drop constraint if exists provider_keys_provider_check;
alter table provider_keys add constraint provider_keys_provider_check check (provider ~ '^[a-z][a-z0-9_]{0,39}$');
