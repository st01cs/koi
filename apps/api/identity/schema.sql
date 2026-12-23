create table agent_profiles(id uuid primary key,name text not null,description text not null default '',state text not null default 'active' check(state in ('active','suspended','archived')),maintainer_ids uuid[] not null check(cardinality(maintainer_ids)>0));
insert into agent_profiles(id,name,maintainer_ids) select distinct on (m.actor_id) m.actor_id,m.name,array[h.actor_id] from members m join members h on m.workspace_id=h.workspace_id and h.type='human' and h.role='admin' where m.type='agent' and m.actor_id not in(select system_id from spaces) order by m.actor_id,h.created_at;
alter table agent_profiles enable row level security;
create policy managed on agent_profiles to app using (principal()=any(maintainer_ids) or id=principal()) with check(principal()=any(maintainer_ids));
create function agent_active(id_to_check uuid) returns boolean language sql stable security definer set search_path=public,pg_temp as $$ select not exists(select from agent_profiles where id=id_to_check and state<>'active') $$;
create function agent_access() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if new.state<>'active' and old.state='active' then
  delete from credentials where actor_id=new.id;
  update runs set status='canceled',updated_at=now() where actor_id=new.id and status in ('running','suspended');
  update au_bindings set status='revoked' where agent_id=new.id;
  update au_jobs set status='revoked',error='AGENT_DISABLED' where agent_id=new.id and status in ('queued','leased','running');
 end if;
 return new;
end $$;
create trigger suspend_globally after update of state on agent_profiles for each row execute function agent_access();
alter table members add column project_only boolean not null default false;
create function project_defaults() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 insert into project_roles(workspace_id,project_id,actor_id,role) select new.workspace_id,new.id,actor_id,'none' from members where workspace_id=new.workspace_id and project_only;
 return new;
end $$;
create trigger secure_new_projects after insert on projects for each row execute function project_defaults();
create function project_restrictions() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if new.project_only and not old.project_only then
  insert into project_roles(workspace_id,project_id,actor_id,role) select new.workspace_id,id,new.actor_id,'none' from projects where workspace_id=new.workspace_id on conflict (workspace_id,project_id,actor_id) do update set role='none';
 elsif not new.project_only and old.project_only then
  delete from project_roles where actor_id=new.actor_id and workspace_id=new.workspace_id;
 end if;
 return new;
end $$;
create trigger restrict_existing_projects after update of project_only on members for each row execute function project_restrictions();
