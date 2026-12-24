create extension if not exists btree_gist;
alter table members
  drop constraint members_type_check,
  add constraint members_type_check check (type in ('human','agent','bot')),
  add constraint members_bot_namespace exclude using gist (actor_id with =, (type = 'bot') with <>),
  add unique (workspace_id,actor_id,type);
create unique index members_bot_actor on members(actor_id) where type = 'bot';

create table bots (
  workspace_id uuid not null default tenant(),
  actor_id uuid not null,
  member_type text generated always as ('bot'::text) stored,
  state text not null default 'draft' check (state in ('draft','active','suspended','archived')),
  primary key (workspace_id,actor_id),
  foreign key (workspace_id,actor_id,member_type) references members(workspace_id,actor_id,type)
);

create table agent_configs (
  workspace_id uuid not null default tenant(),
  agent_id uuid primary key default uuidv7(),
  bot_id uuid not null check (agent_id <> bot_id),
  foreign key (workspace_id,bot_id) references bots(workspace_id,actor_id)
);
create index agent_configs_owner on agent_configs(workspace_id,bot_id);

create table legacy_identity_map (
  workspace_id uuid not null default tenant(),
  legacy_actor_id uuid not null,
  bot_id uuid not null,
  primary key (workspace_id,legacy_actor_id),
  foreign key (workspace_id,bot_id) references bots(workspace_id,actor_id)
);
