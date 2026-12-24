create table bot_dispatches (
 workspace_id uuid not null default tenant(), id uuid not null default uuidv7(),
 issue_id uuid not null, issue_version int not null, bot_id uuid not null default principal(),
 bot_version int not null, binding_id uuid not null, binding_generation int not null,
 device_generation int not null, connection_generation int not null, config_version int not null,
 expires_at timestamptz not null default now()+interval '5 minutes',
 primary key(workspace_id,id), unique(workspace_id,issue_id),
 foreign key(workspace_id,issue_id) references issues(workspace_id,id) on delete cascade,
 foreign key(workspace_id,bot_id) references bots,
 foreign key(workspace_id,binding_id) references routing_bindings
);
create index dispatch_ready on bot_dispatches(workspace_id,binding_id,expires_at);
-- A run credential expires with the lease, even if a cancellation came from a different entry point.
create function fence_run_credential() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if new.status<>'running' then
   delete from credentials where space_id=new.workspace_id and actor_id=new.actor_id and scope='run:'||new.id;
 else
   update credentials set expires_at=new.lease_until where space_id=new.workspace_id and actor_id=new.actor_id and scope='run:'||new.id;
 end if;
 return new;
end $$;
create trigger run_access after update of lease_until,status on runs for each row when (old.data ? 'bindingId') execute function fence_run_credential();
