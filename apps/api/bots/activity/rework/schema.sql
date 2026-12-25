-- Capture opt-in in the review transaction. A later policy change must never replay history.
create function activity_review_changes() returns trigger language plpgsql as $$
begin
 insert into activity_wakes(bot_id,actor_id,project_id,issue_id,source,source_id,due_at)
 select p.bot_id,new.actor_id,i.project_id,i.id,'review.changes',new.id,clock_timestamp()
 from issues i join activity_policies p on p.project_id=i.project_id and p.bot_id=i.assignee_id
 join bots b on b.actor_id=p.bot_id and b.kind='ordinary'
 where i.id=new.issue_id and i.project_id=new.project_id and i.assignment='accepted' and i.status='In Progress'
   and i.fields#>'{jira,automation}' is distinct from 'false'::jsonb
   and p.assignment_mode='execute' and p.level>=2 and p.bot_id<>new.actor_id
   and new.data#>>'{rework,botId}'=p.bot_id::text and new.data#>'{rework,issueVersion}'=to_jsonb(i.version)
   and new.data->'revision'=to_jsonb(i.revision)
 for share of p
 on conflict do nothing;
 return null;
end $$;
create trigger activity_review_changes after insert on events for each row when (
 new.action='review.completed' and new.data->>'schemaVersion'='2' and new.data->>'decision'='changes'
 and new.data ? 'rework' and new.data->>'migrating' is distinct from 'true'
 and new.data->>'suppressed' is distinct from 'true') execute function activity_review_changes();

-- A manual start can win before the first tick. Finishing an older run never consumes a review.
create index activity_rework_issue on activity_wakes(workspace_id,issue_id) where source='review.changes';
create function activity_rework_started() returns trigger language plpgsql as $$
begin
 update activity_wakes set state='handled',run_id=new.id,reason=null
 where issue_id=new.issue_id and bot_id=new.actor_id and source='review.changes'
   and state in ('queued','ready','paused','blocked');
 return null;
end $$;
create trigger activity_rework_started after insert on runs for each row when (
 new.status='running' and new.data->>'scope'='write' and new.data->>'primaryId' is null)
 execute function activity_rework_started();
