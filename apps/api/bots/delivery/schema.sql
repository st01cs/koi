-- V1 rows have no primaryId and remain subject to the same uniqueness constraint.
create unique index delivery_one_primary on runs(workspace_id,issue_id)
  where status in ('running','suspended') and data->>'primaryId' is null;
drop index live_run, execution_one_primary;
create index delivery_helpers on runs(workspace_id,(data->>'primaryId')) where data ? 'primaryId';

-- Worker expiry, reassignment, revocation and manual cancellation all fence the children.
create function fence_helpers() returns trigger language plpgsql as $$
begin
  update runs set status='canceled',lease_until=clock_timestamp(),updated_at=clock_timestamp()
    where workspace_id=new.workspace_id and issue_id=new.issue_id and data->>'primaryId'=new.id::text
      and status in ('running','suspended');
  return null;
end $$;
create trigger fence_helpers after update of status on runs for each row
  when (old.data->>'primaryId' is null and old.status='running' and new.status<>'running')
  execute function fence_helpers();

create table delivery_stops (
  workspace_id uuid not null default tenant(), scope text not null check(scope in
    ('workspace','project','bot','agent','binding','device','activity','run')),
  target_id uuid not null, stopped boolean not null, stopped_at timestamptz not null default clock_timestamp(),
  actor_id uuid not null default principal(), reason text not null,
  primary key(workspace_id,scope,target_id), foreign key(workspace_id,actor_id) references members
);
