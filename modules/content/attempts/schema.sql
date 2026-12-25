-- A heartbeat renews the same attempt. Resuming a suspended run starts another.
alter table runs add column content_attempt integer not null default 1;
create function advance_content_attempt() returns trigger language plpgsql as $$
begin
 new.content_attempt:=old.content_attempt+1;
 return new;
end $$;
create trigger advance_content_attempt before update of status on runs for each row
 when (old.status='suspended' and new.status='running') execute function advance_content_attempt();
create policy draft_attempt on content_drafts as restrictive to app using (
 exists(select from runs r where r.id=content_drafts.run_id and r.content_attempt=content_drafts.attempt and r.data->>'scope'='write')
);
