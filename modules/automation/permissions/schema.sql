-- A missing grant preserves the original eight built-in actions. An empty set denies all.
create table au_permissions (
  workspace_id uuid not null default tenant(), project_id uuid not null,
  version int not null check (version > 0), allowed text[] not null,
  primary key (workspace_id,project_id),
  foreign key (workspace_id,project_id) references projects(workspace_id,id)
);

-- Keep existing actor IDs, Home history, rule and event attribution intact.
drop trigger bot_home_created on bots;
create trigger bot_home_created after insert on bots for each row when (new.kind='ordinary') execute function initialize_bot_home();

-- Do not infer the executor of an older attempt from the current workspace identity.
alter table au_history add column actor_id uuid,
  add foreign key(workspace_id,actor_id) references members(workspace_id,actor_id);

alter table au_rules add column archived boolean not null default false,
  add column effective_at timestamptz, add check (not archived or not enabled);
alter table au_history add column rule_name text;
