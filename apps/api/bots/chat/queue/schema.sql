-- A null source means a fixed diagnostic prompt. Never duplicate a transcript or store a test result body.
create table chat_jobs (
  workspace_id uuid not null default tenant(), id uuid not null default uuidv7(), requester_id uuid not null default principal(),
  bot_id uuid not null, agent_id uuid not null, runner_id uuid not null, device_generation int not null,
  config_version int not null, connection_id uuid not null, connection_generation int not null,
  profile text not null, fingerprint text not null, engine text not null, model text not null,
  room_id uuid, message_id uuid, check ((room_id is null) = (message_id is null)),
  status text not null default 'queued' check (status in ('queued','running','passed','failed')),
  created_at timestamptz not null default now(), started_at timestamptz,
  expires_at timestamptz not null default now()+interval '5 minutes',
  primary key (workspace_id,id), unique (workspace_id,room_id,message_id),
  foreign key (workspace_id,requester_id) references members,
  foreign key (workspace_id,bot_id,agent_id,runner_id) references agent_placements(workspace_id,bot_id,agent_id,runner_id),
  foreign key (workspace_id,bot_id,agent_id,config_version) references agent_config_revisions,
  foreign key (workspace_id,room_id,message_id) references chat_messages on delete cascade
);
create index chat_queue on chat_jobs(workspace_id,runner_id,id) where status='queued';
create index chat_usage on chat_jobs(workspace_id,bot_id,agent_id,started_at);
create index chat_test on chat_jobs(workspace_id,bot_id,agent_id,id desc) where message_id is null;

-- Explicit chat and diagnostics consume the same Bot budget and capacity as issue runs, not a project binding.
alter function routing_load(uuid,uuid,uuid,uuid,uuid) rename to issue_routing_load;
create function routing_load(subject uuid, agent uuid, runner uuid, binding uuid, connection uuid)
returns table(daily int,bot_load int,agent_load int,device_load int,binding_load int,connection_load int)
language sql stable set search_path=public,pg_temp as $$
  select u.daily+j.daily,u.bot_load+j.bot_load,u.agent_load+j.agent_load,u.device_load+j.device_load,
    u.binding_load,u.connection_load+j.connection_load
  from issue_routing_load(subject,agent,runner,binding,connection) u cross join (
    select count(*) filter(where bot_id=subject and started_at>=date_trunc('day',now(),'UTC'))::int as daily,
      count(*) filter(where busy and bot_id=subject)::int as bot_load,
      count(*) filter(where busy and agent_id=agent)::int as agent_load,
      count(*) filter(where busy and runner_id=runner)::int as device_load,
      count(*) filter(where busy and connection_id=connection)::int as connection_load
    from (select *,status='running' and expires_at>now() as busy from chat_jobs where workspace_id=tenant()
      and (started_at>=date_trunc('day',now(),'UTC') or status='running' and expires_at>now())) c
  ) j
$$;
