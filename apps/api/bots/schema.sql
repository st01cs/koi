alter table spaces add column bot_model boolean not null default false;
alter table bots
  add column username text,
  add column description text not null default '',
  add column maintainer_ids uuid[] not null default '{}',
  add column kind text not null default 'ordinary' check(kind in ('ordinary','automation')),
  add column template text not null default 'blank',
  add column version integer not null default 1;
create unique index automation_per_workspace on bots(workspace_id) where kind='automation';
create table actor_handles (
 workspace_id uuid not null default tenant(), username text not null, actor_id uuid not null, protected_until timestamptz,
 primary key(workspace_id,username), foreign key(workspace_id,actor_id) references members(workspace_id,actor_id)
);
create unique index current_handle on actor_handles(workspace_id,actor_id) where protected_until is null;
-- Lifecycle gates must see outstanding assignments even outside a maintainer's project grants.
create function bot_responsibilities(subject uuid) returns boolean language sql stable security definer set search_path=public,pg_temp as $$
 select exists(select from issues where workspace_id=tenant() and assignee_id=subject and status not in ('Done','Canceled'))
   or exists(select from runs where workspace_id=tenant() and actor_id=subject and status in ('running','suspended'))
   or exists(select from records where workspace_id=tenant() and kind in ('decision','handoff','review','blocker') and data->>'status'='open' and data->>'toId'=subject::text)
$$;
create function revoke_bot_access() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if new.type='bot' and (new.status<>'active' or new.role not in ('member','admin')) then
  delete from credentials where space_id=new.workspace_id and actor_id=new.actor_id;
  update runs set status='canceled',lease_until=clock_timestamp(),updated_at=now() where workspace_id=new.workspace_id and actor_id=new.actor_id and status in ('running','suspended');
 end if;
 return new;
end $$;
create trigger revoke_bot after update of status,role on members for each row execute function revoke_bot_access();
