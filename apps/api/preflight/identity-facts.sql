select m.actor_id, p.state as profile_state,
    exists(select from members other where other.actor_id=m.actor_id and other.workspace_id<>tenant()) as shared,
    exists(select from members h where h.workspace_id=tenant() and h.actor_id=any(p.maintainer_ids)
      and h.type='human' and h.status='active' and h.role<>'none') as maintained,
    encode(sha256(convert_to(to_jsonb(p)::text,'UTF8')),'hex') as profile_stamp
  from members m left join agent_profiles p on p.id=m.actor_id
  where m.workspace_id=tenant() and m.type='agent'
