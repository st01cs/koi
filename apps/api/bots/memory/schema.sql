create table bot_memory_erasures (
  workspace_id uuid not null default tenant(),bot_id uuid not null,id uuid not null,
  erased_at timestamptz not null default clock_timestamp(),
  primary key (workspace_id,bot_id,id), foreign key (workspace_id,bot_id) references bots
);
create table bot_memories (
  workspace_id uuid not null default tenant(),bot_id uuid not null,id uuid not null default uuidv7(),project_id uuid not null,
  actor_id uuid not null default principal(),editor_id uuid not null default principal(),issue_id uuid,
  created_at timestamptz not null default now(),updated_at timestamptz not null default now(),expires_at timestamptz,
  visibility text not null check(visibility in ('private','bot')),
  kind text not null check(kind in ('method','fact','experience','preference','relationship')),
  state text not null default 'candidate' check(state in ('candidate','active','disputed','archived','stale','forgotten')),
  pinned boolean not null default false,version int not null default 1,content text not null,tags text[] not null,
  evidence uuid[] not null default '{}',
  primary key(workspace_id,bot_id,id), unique(workspace_id,bot_id,project_id,id),
  foreign key(workspace_id,bot_id) references bots, foreign key(workspace_id,project_id) references projects(workspace_id,id),
  foreign key(workspace_id,actor_id) references members, foreign key(workspace_id,editor_id) references members,
  foreign key(workspace_id,issue_id) references issues(workspace_id,id)
);
create table bot_memory_history (
  workspace_id uuid not null default tenant(),bot_id uuid not null,id uuid not null,version int not null,
  content text not null,expires_at timestamptz,editor_id uuid not null,updated_at timestamptz not null,action text not null,
  primary key(workspace_id,bot_id,id,version), foreign key(workspace_id,bot_id,id) references bot_memories on delete cascade,
  foreign key(workspace_id,editor_id) references members
);
create table bot_skills (
  workspace_id uuid not null default tenant(),bot_id uuid not null,id uuid not null default uuidv7(),project_id uuid not null,
  version int not null,memory_id uuid not null,memory_version int not null,tools text[] not null,
  actor_id uuid not null default principal(),reviewer_id uuid,check(actor_id<>reviewer_id),
  state text not null default 'pending' check(state in ('pending','approved','rejected','validated','enabled','disabled')),
  primary key(workspace_id,bot_id,id,version),foreign key(workspace_id,actor_id) references members,
  foreign key(workspace_id,reviewer_id) references members,
  foreign key(workspace_id,bot_id,project_id,memory_id) references bot_memories(workspace_id,bot_id,project_id,id) on delete cascade,
  foreign key(workspace_id,bot_id,memory_id,memory_version) references bot_memory_history on delete cascade
);
create unique index bot_skill_enabled on bot_skills(workspace_id,bot_id,id) where state='enabled';
create function suppress_erased_memory() returns trigger language plpgsql as $$
begin
  if exists(select from bot_memory_erasures where (workspace_id,bot_id,id)=(new.workspace_id,new.bot_id,new.id)) then
    raise exception 'MEMORY_ERASED';
  end if;
  return new;
end $$;
create trigger prevent_memory_revival before insert or update on bot_memories for each row execute function suppress_erased_memory();
create function purge_erased_memory() returns trigger language plpgsql as $$
begin
  delete from bot_memories where (workspace_id,bot_id,id)=(new.workspace_id,new.bot_id,new.id);
  return new;
end $$;
create trigger purge_memory after insert on bot_memory_erasures for each row execute function purge_erased_memory();
alter table bot_skills add column created_at timestamptz not null default now();
create policy memory_access on bot_memories as restrictive for select to app using (
  (visibility='bot' or actor_id=principal()) and project_id in(select id from projects)
  and (bot_id=principal() or exists(select from members where actor_id=principal() and type='human' and role='admin'))
);
create policy history_access on bot_memory_history as restrictive for select to app using (
  exists(select from bot_memories m where m.bot_id=bot_memory_history.bot_id and m.id=bot_memory_history.id)
);
create policy skills_access on bot_skills as restrictive for select to app using (
  exists(select from bot_memories m where m.bot_id=bot_skills.bot_id and m.id=bot_skills.memory_id)
);
