alter table records add column content_version integer not null default 1;
alter table chat_messages add column content_since integer not null default 1;

create table content_revisions (
 workspace_id uuid not null default tenant(), record_id uuid, room_id uuid, message_id uuid,
 revision integer not null check(revision>0), owner_version integer not null check(owner_version>0),
 document jsonb not null check(jsonb_typeof(document)='object'), created_at timestamptz not null default now(),
 check ((record_id is null) <> (message_id is null) and (room_id is null)=(message_id is null)),
 foreign key(workspace_id,record_id) references records(workspace_id,id) on delete cascade,
 foreign key(workspace_id,room_id,message_id) references chat_messages on delete cascade,
 unique nulls not distinct(workspace_id,record_id,room_id,message_id,revision),
 unique nulls not distinct(workspace_id,record_id,room_id,message_id,owner_version)
);
create policy content_owner on content_revisions as restrictive to app using (
 exists(select from members where actor_id=principal() and status='active' and role<>'none') and (
 exists(select from records r where r.id=content_revisions.record_id and r.kind='comment') or
 exists(select from chat_messages m where m.room_id=content_revisions.room_id and m.id=content_revisions.message_id and m.state='complete'))
) with check (
 exists(select from members where actor_id=principal() and status='active' and role in ('admin','member')) and (
 exists(select from records r where r.id=content_revisions.record_id and r.kind='comment' and r.actor_id=principal() and r.content_version=owner_version) or
 exists(select from chat_messages m where m.room_id=content_revisions.room_id and m.id=content_revisions.message_id
   and m.state='complete' and m.actor_id=principal() and m.version=owner_version))
);

create function version_comment() returns trigger language plpgsql as $$
begin
 if old.kind='comment' then new.content_version:=old.content_version+1; end if;
 return new;
end $$;
create trigger version_comment before update of data on records for each row execute function version_comment();

create function chat_content_lifecycle() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if new.state='withdrawn' then
  delete from content_revisions where workspace_id=old.workspace_id and room_id=old.room_id and message_id=old.id;
 elsif new.body is distinct from old.body or new.previous is distinct from old.previous then
  new.content_since:=new.version;
 end if;
 return new;
end $$;
create trigger chat_content_lifecycle before update of state,body on chat_messages for each row execute function chat_content_lifecycle();

create table content_drafts (
 workspace_id uuid not null default tenant(), run_id uuid not null, attempt integer not null check(attempt>0),
 sequence integer not null check(sequence>0), document jsonb not null check(jsonb_typeof(document)='object'),
 primary key(workspace_id,run_id,attempt), foreign key(workspace_id,run_id) references runs(workspace_id,id) on delete cascade
);
create policy draft_owner on content_drafts as restrictive to app using (
 exists(select from runs r where r.id=content_drafts.run_id and r.actor_id=principal() and r.status='running' and r.lease_until>clock_timestamp())
);
create function discard_content_draft() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 delete from content_drafts where workspace_id=old.workspace_id and run_id=old.id;
 return new;
end $$;
create trigger discard_content_draft after update of status on runs for each row when (new.status<>'running') execute function discard_content_draft();
