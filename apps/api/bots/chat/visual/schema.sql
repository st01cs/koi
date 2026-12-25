alter table chat_messages
  add column visual_preview jsonb,
  add column previous_report uuid,
  add foreign key(workspace_id,room_id,previous_report) references chat_messages,
  add check(visual_preview is null or (state in ('streaming','background') and jsonb_typeof(visual_preview)='object'));
create index chat_report_versions on chat_messages(workspace_id,room_id,previous_report) where previous_report is not null;

create function clear_chat_preview() returns trigger language plpgsql as $$
begin
  if new.state not in ('streaming','background') then new.visual_preview:=null; end if;
  if new.state='withdrawn' then new.previous_report:=null; end if;
  return new;
end $$;
create trigger clear_chat_preview before update of state on chat_messages for each row execute function clear_chat_preview();
