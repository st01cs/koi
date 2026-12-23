create table confirmations(workspace_id uuid not null default tenant(),id uuid primary key default gen_random_uuid(),actor_id uuid not null default principal(),action text not null,fingerprint text not null,expires_at timestamptz not null default now()+interval '10 minutes',foreign key(workspace_id,actor_id) references members);
create table audit(workspace_id uuid not null default tenant(),event_id uuid not null,actor_id uuid not null,action text not null,subject uuid,project_id uuid,request_id text,created_at timestamptz not null default now(),primary key(workspace_id,event_id));
create function journal_event() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 insert into audit(workspace_id,event_id,actor_id,action,subject,project_id,request_id) values(new.workspace_id,new.id,new.actor_id,new.action,new.issue_id,new.project_id,current_setting('app.request_id',true));
 return new;
end $$;
create trigger journal after insert on events for each row execute function journal_event();
insert into audit(workspace_id,event_id,actor_id,action,subject,project_id,created_at) select workspace_id,id,actor_id,action,issue_id,project_id,created_at from events;
create index actor_permissions on project_roles(workspace_id, actor_id, project_id);
create index record_project on records(workspace_id,project_id,kind,id desc);
create index migration_issue_source on issues(workspace_id, (fields->'jira'->>'key'));
