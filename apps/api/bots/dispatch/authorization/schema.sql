-- A one-shot human request is never inferred from a device or Bot supplied flag.
alter table bot_dispatches add column requested_by uuid,
  add foreign key(workspace_id,requested_by) references members;

-- A placement can be detached, or the same account used on behalf of another Bot.
-- Project filtering must not make those runs disappear from its limits.
create function profile_load(runner uuid, identity_key text)
returns table(daily int,busy boolean)
language sql stable security definer set search_path=public,pg_temp as $$
  select count(*) filter(where r.data->>'background'='true' and r.created_at>=date_trunc('day',now(),'UTC'))::int,
    coalesce(bool_or(r.status in ('running','suspended')),false) or exists(
      select from chat_jobs j where j.workspace_id=tenant() and j.runner_id=runner and j.fingerprint=identity_key
        and j.status='running' and j.expires_at>now())
  from runs r join agent_placements p on p.workspace_id=r.workspace_id and p.bot_id=r.actor_id and p.agent_id::text=r.data->>'agentId'
  where r.workspace_id=tenant() and p.runner_id=runner and p.fingerprint=identity_key and not p.manual
    and (r.status in ('running','suspended') or r.created_at>=date_trunc('day',now(),'UTC'))
$$;
