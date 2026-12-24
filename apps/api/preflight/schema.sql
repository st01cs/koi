create function upgrade_identity_facts() returns table(
  actor_id uuid, profile_state text, shared boolean, maintained boolean, profile_stamp text
) language sql stable security definer set search_path=public,pg_temp as $$
  select * from (
{{identity-facts.sql}}
  ) facts where exists(
    select from members where workspace_id=tenant() and actor_id=principal()
      and type='human' and role='admin' and status='active'
      and not exists(select from project_roles where workspace_id=tenant() and actor_id=principal() and role='none')
  )
$$;
revoke all on function upgrade_identity_facts() from public;
grant execute on function upgrade_identity_facts() to app;
