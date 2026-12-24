create table chat_rooms (
 workspace_id uuid not null default tenant() references spaces,
 id uuid not null default uuidv7(), participant_ids uuid[] not null check(cardinality(participant_ids) between 2 and 51),
 project_id uuid, topic text, temporary boolean not null,
 cursor integer not null default 0, last_activity timestamptz not null default now(),
 primary key(workspace_id,id), foreign key(workspace_id,project_id) references projects(workspace_id,id)
);
create unique index chat_default_pair on chat_rooms(workspace_id,participant_ids,project_id) nulls not distinct
 where cardinality(participant_ids)=2 and not temporary and topic is null;
create index chat_expiry on chat_rooms(workspace_id,last_activity) where temporary;
create index chat_participants on chat_rooms using gin(participant_ids);
create policy chat_access on chat_rooms as restrictive to app using (
 participant_ids @> array[principal()] and (project_id is null or exists(select from projects where id=chat_rooms.project_id))
 and (not temporary or last_activity>statement_timestamp()-interval '24 hours')
);

create table chat_messages (
 workspace_id uuid not null default tenant(), room_id uuid not null, id uuid not null default uuidv7(),
 actor_id uuid not null default principal(), reply_to uuid, record_id uuid,
 body text, previous text[] not null default '{}', wake_ids uuid[] not null default '{}',
 state text not null check(state in ('streaming','background','stopped','complete','withdrawn')),
 resolved boolean not null default false, version integer not null default 1, position integer not null, changed integer not null,
 primary key(workspace_id,room_id,id), foreign key(workspace_id,room_id) references chat_rooms on delete cascade,
 foreign key(workspace_id,actor_id) references members,
 foreign key(workspace_id,room_id,reply_to) references chat_messages,
 foreign key(workspace_id,record_id) references records(workspace_id,id) on delete set null (record_id),
 unique(workspace_id,room_id,changed), check(body is null or length(body)<=16000)
);
create index chat_cards on chat_messages(workspace_id,record_id) where record_id is not null;
create table chat_reads (
 workspace_id uuid not null default tenant(), room_id uuid not null, actor_id uuid not null default principal(),
 cursor integer not null, primary key(workspace_id,room_id,actor_id),
 foreign key(workspace_id,room_id) references chat_rooms on delete cascade,
 foreign key(workspace_id,actor_id) references members
);
create table chat_sources (
 workspace_id uuid not null default tenant(), room_id uuid not null, message_id uuid not null, issue_id uuid not null,
 primary key(workspace_id,room_id,message_id,issue_id),
 foreign key(workspace_id,room_id,message_id) references chat_messages on delete cascade,
 foreign key(workspace_id,issue_id) references issues(workspace_id,id) on delete cascade
);
create policy chat_message_access on chat_messages as restrictive to app using (exists(select from chat_rooms where id=room_id));
create policy chat_read_access on chat_reads as restrictive to app using (actor_id=principal() and exists(select from chat_rooms where id=room_id));
create policy chat_source_access on chat_sources as restrictive to app using (exists(select from chat_rooms where id=room_id) and exists(select from issues where id=issue_id));

-- A decision may be resolved outside the conversation. Advance its cursor without copying the decision payload.
create function chat_card_change() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare card record; seq integer;
begin
 for card in select room_id,id from chat_messages where workspace_id=tenant() and workspace_id=new.workspace_id and record_id=new.id and state<>'withdrawn' order by room_id,id loop
  update chat_rooms set cursor=cursor+1 where workspace_id=tenant() and id=card.room_id returning cursor into seq;
  update chat_messages set changed=seq where workspace_id=tenant() and room_id=card.room_id and id=card.id and record_id=new.id;
 end loop;
 return new;
end $$;
create trigger chat_card_updated after update of data on records for each row
 when (new.kind in ('decision','approval','blocker','handoff','tool_request')) execute function chat_card_change();

-- The worker is deliberately not a member of private rooms. Only expired rows in its current tenant can be purged.
create function expire_chats() returns void language sql security definer set search_path=public,pg_temp as $$
 delete from chat_rooms where workspace_id=tenant() and temporary and last_activity<=statement_timestamp()-interval '24 hours'
$$;
