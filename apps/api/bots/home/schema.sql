create table bot_home_proposals (
  workspace_id uuid not null default tenant(), bot_id uuid not null,
  id uuid not null default uuidv7(), actor_id uuid not null default principal(),
  source text not null check(source in ('edit','restore')), reason text not null,
  changes jsonb not null check(jsonb_typeof(changes)='array'),
  created_at timestamptz not null default now(), decision text check(decision in ('approve','reject')),
  reviewer_id uuid, reviewed_at timestamptz,
  check((decision is null)=(reviewer_id is null) and (decision is null)=(reviewed_at is null)),
  primary key(workspace_id,bot_id,id),
  foreign key(workspace_id,bot_id) references bots,
  foreign key(workspace_id,actor_id) references members,
  foreign key(workspace_id,reviewer_id) references members
);

create table bot_home_versions (
  workspace_id uuid not null default tenant(), bot_id uuid not null,
  path text collate "C" not null, version integer not null check(version>0),
  content text, reason text not null, actor_id uuid, proposal_id uuid,
  source text not null check(source in ('initial','edit','restore','clone')),
  created_at timestamptz not null default now(),
  check((source='initial')=(actor_id is null)),
  check(path not in ('SOUL.md','Memory.md','AGENTS.md') or content is not null),
  primary key(workspace_id,bot_id,path,version),
  foreign key(workspace_id,bot_id) references bots,
  foreign key(workspace_id,actor_id) references members,
  foreign key(workspace_id,bot_id,proposal_id) references bot_home_proposals
);

create function bot_home_defaults() returns table(path text,content text)
language sql immutable as $$
  values ('SOUL.md', E'# SOUL\n\nLanguage: auto\n\nRespect the current task and ask before taking risks.\n'),
         ('AGENTS.md', E'# AGENTS\n\nWork within granted access. Verify changes and report blockers.\n'),
         ('Memory.md', E'# Memory\n')
$$;

create function initialize_bot_home() returns trigger language plpgsql as $$
begin
  insert into bot_home_versions(workspace_id,bot_id,path,version,content,source,reason)
    select new.workspace_id,new.actor_id,path,1,content,'initial','Bot Home' from bot_home_defaults();
  return new;
end $$;
create trigger bot_home_created after insert on bots for each row execute function initialize_bot_home();

insert into bot_home_versions(workspace_id,bot_id,path,version,content,source,reason)
  select b.workspace_id,b.actor_id,d.path,1,d.content,'initial','Bot Home'
  from bots b cross join bot_home_defaults() d;
