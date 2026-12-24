alter table agent_configs add unique (workspace_id,bot_id,agent_id);

create table routing_connections (
  workspace_id uuid not null default tenant(), bot_id uuid not null, id uuid not null default uuidv7(),
  spec jsonb not null, state text not null default 'active' check (state in ('active','expired','revoked')),
  generation int not null default 1, updated_at timestamptz not null default now(),
  primary key (workspace_id,bot_id,id), foreign key (workspace_id,bot_id) references bots(workspace_id,actor_id)
);
create table agent_config_revisions (
  workspace_id uuid not null default tenant(), bot_id uuid not null, agent_id uuid not null,
  version int not null check (version>0), connection_id uuid not null, config jsonb not null,
  author_id uuid not null default principal(), created_at timestamptz not null default now(),
  primary key (workspace_id,bot_id,agent_id,version),
  foreign key (workspace_id,bot_id,agent_id) references agent_configs(workspace_id,bot_id,agent_id),
  foreign key (workspace_id,bot_id,connection_id) references routing_connections,
  foreign key (workspace_id,author_id) references members
);
create table routing_budgets (
  workspace_id uuid not null default tenant(), bot_id uuid not null,
  daily_runs int not null check (daily_runs>=0), slots int not null check (slots>0),
  primary key (workspace_id,bot_id), foreign key (workspace_id,bot_id) references bots(workspace_id,actor_id)
);
create table routing_devices (
  workspace_id uuid not null default tenant(), id uuid not null default uuidv7(), owner_id uuid not null default principal(),
  name text not null, purpose text not null, trust int not null check (trust between 0 and 4), slots int not null check (slots>0),
  pair_digest text, pair_until timestamptz, credential_digest text, valid_until timestamptz,
  generation int not null default 1, revoked boolean not null default false,
  report jsonb, last_seen timestamptz,
  primary key (workspace_id,id), foreign key (workspace_id,owner_id) references members
);
create table routing_bindings (
  workspace_id uuid not null default tenant(), id uuid not null default uuidv7(), bot_id uuid not null, agent_id uuid not null,
  runner_id uuid not null, project_id uuid not null, connection_id uuid not null, model text not null, mode text not null,
  slots int not null check (slots>0), valid_until timestamptz not null,
  state text not null default 'active' check (state in ('active','paused','revoked')), generation int not null default 1,
  primary key (workspace_id,id), foreign key (workspace_id,bot_id,agent_id) references agent_configs(workspace_id,bot_id,agent_id),
  foreign key (workspace_id,runner_id) references routing_devices, foreign key (workspace_id,project_id) references projects(workspace_id,id),
  foreign key (workspace_id,bot_id,connection_id) references routing_connections
);
create index routing_bindings_bot on routing_bindings(workspace_id,bot_id,agent_id);
create index routing_bindings_device on routing_bindings(workspace_id,runner_id);

-- A project-hidden run still occupies a shared device. Return only counts for the current tenant.
create function routing_load(subject uuid, agent uuid, runner uuid, binding uuid, connection uuid)
returns table(daily int,bot_load int,agent_load int,device_load int,binding_load int,connection_load int)
language sql stable security definer set search_path=public,pg_temp as $$
  select count(*) filter(where actor_id=subject and created_at>=date_trunc('day',now(),'UTC'))::int,
    count(*) filter(where busy and actor_id=subject)::int,
    count(*) filter(where busy and data->>'agentId'=agent::text)::int,
    count(*) filter(where busy and data->>'runnerId'=runner::text)::int,
    count(*) filter(where busy and data->>'bindingId'=binding::text)::int,
    count(*) filter(where busy and data->>'connectionId'=connection::text)::int
  from (select *,status in ('running','suspended') as busy from runs where workspace_id=tenant()
    and (status in ('running','suspended') or created_at>=date_trunc('day',now(),'UTC'))) r
$$;
