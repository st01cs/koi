-- Check hidden projects as well as visible ones, without exposing their contents.
create or replace function bot_responsibilities(subject uuid) returns boolean language sql stable security definer set search_path=public,pg_temp as $$
 select exists(select from issues where workspace_id=tenant() and assignee_id=subject and status not in ('Done','Canceled'))
   or exists(select from runs where workspace_id=tenant() and actor_id=subject and status in ('running','suspended'))
   or exists(select from au_rules where workspace_id=tenant() and enabled and target_id=subject)
   or exists(select from activity_schedules where workspace_id=tenant() and enabled and bot_id=subject)
   or exists(select from records r join issues i on i.workspace_id=r.workspace_id and i.id=r.issue_id
     where r.workspace_id=tenant() and r.data->>'status'='open' and (
       (r.kind in ('decision','blocker','approval') and r.data->>'toId'=subject::text)
       or (r.kind='handoff' and r.data->>'toId'=subject::text and r.data->>'version'=i.version::text)
       or (r.kind='submission' and (r.data->>'toId'=subject::text or r.actor_id=subject) and r.data->>'revision'=i.revision::text)))
$$;
