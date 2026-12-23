alter table issues add column description_doc jsonb;
create table document_versions(workspace_id uuid not null default tenant(),id uuid primary key default uuidv7(),project_id uuid,issue_id uuid,record_id uuid,actor_id uuid not null default principal(),body jsonb not null,created_at timestamptz not null default now(),foreign key(workspace_id,actor_id) references members,foreign key(workspace_id,issue_id) references issues(workspace_id,id) on delete cascade,foreign key(workspace_id,record_id) references records(workspace_id,id) on delete cascade);
create index document_history on document_versions(workspace_id,issue_id,record_id,id desc);
create function snapshot_body() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if tg_table_name='issues' then
  if new.description_doc is not null and (tg_op='INSERT' or new.description_doc is distinct from old.description_doc) then
   insert into document_versions(workspace_id,project_id,issue_id,body) values(new.workspace_id,new.project_id,new.id,new.description_doc);
  end if;
 elsif new.kind in ('comment','doc') and new.data ? 'bodyDoc' and (tg_op='INSERT' or new.data->'bodyDoc' is distinct from old.data->'bodyDoc') then
  insert into document_versions(workspace_id,project_id,issue_id,record_id,actor_id,body) values(new.workspace_id,new.project_id,new.issue_id,new.id,coalesce(principal(),new.actor_id),new.data->'bodyDoc');
 end if;
 return new;
end $$;
create trigger issue_body after insert or update of description_doc on issues for each row execute function snapshot_body();
create trigger record_body after insert or update of data on records for each row execute function snapshot_body();
