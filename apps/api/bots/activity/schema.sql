create table activity_policies (
 workspace_id uuid not null default tenant(), bot_id uuid not null, project_id uuid not null,
 level int not null check(level between 0 and 4), daily_creates int not null check(daily_creates between 0 and 100),
 primary key(workspace_id,bot_id,project_id),foreign key(workspace_id,bot_id) references bots,
 foreign key(workspace_id,project_id) references projects(workspace_id,id)
);
create table activity_schedules (
 workspace_id uuid not null default tenant(), id uuid not null default uuidv7(), bot_id uuid not null,
 project_id uuid not null, owner_id uuid not null default principal(), spec jsonb not null,
 next_at timestamptz, enabled boolean not null default true, last_at timestamptz, last_result text,
 used int not null default 0, used_day text,
 primary key(workspace_id,id), foreign key(workspace_id,bot_id) references bots,
 foreign key(workspace_id,project_id) references projects(workspace_id,id), foreign key(workspace_id,owner_id) references members
);
create index activity_due on activity_schedules(workspace_id,next_at) where enabled;
create unique index activity_task on activity_schedules(workspace_id,bot_id,project_id,(spec->>'task')) where enabled;
create table activity_checks (
 workspace_id uuid not null default tenant(), id uuid not null default uuidv7(), schedule_id uuid not null,
 result text not null, count int not null, created_at timestamptz not null default clock_timestamp(),
 primary key(workspace_id,id), foreign key(workspace_id,schedule_id) references activity_schedules
);
create index activity_recent on activity_checks(workspace_id,schedule_id,id desc);
create table activity_chains (
 workspace_id uuid not null default tenant(), id uuid not null default uuidv7(), origin_id uuid not null,
 initiator uuid not null, scope_id uuid not null, depth int not null default 0, pair uuid[], rounds int not null default 0,
 idle int not null default 0, progress text, derived int not null default 0, reason text, last_id uuid,
 primary key(workspace_id,id),foreign key(workspace_id,initiator) references members
);
create index activity_scope on activity_chains(workspace_id,scope_id,id desc);
create table activity_wakes (
 workspace_id uuid not null default tenant(), id uuid not null default uuidv7(), bot_id uuid not null,
 project_id uuid, issue_id uuid, room_id uuid, actor_id uuid not null, source text not null, source_id uuid not null,
 state text not null default 'queued' check(state in ('queued','ready','paused','handled','merged','stale','blocked')),
 due_at timestamptz not null, created_at timestamptz not null default clock_timestamp(),
 chain_id uuid, parent_id uuid, merged_into uuid, run_id uuid, reason text,
 primary key(workspace_id,id), unique(workspace_id,bot_id,source_id),
 foreign key(workspace_id,bot_id) references bots, foreign key(workspace_id,actor_id) references members,
 foreign key(workspace_id,project_id) references projects(workspace_id,id),
 foreign key(workspace_id,issue_id) references issues(workspace_id,id) on delete cascade,
 foreign key(workspace_id,room_id) references chat_rooms on delete cascade,
 foreign key(workspace_id,chain_id) references activity_chains,
 check(num_nonnulls(issue_id,room_id)=1)
);
create index activity_queue on activity_wakes(workspace_id,due_at) where state in ('queued','blocked');
create index activity_target on activity_wakes(workspace_id,bot_id,project_id,id desc);
create index activity_merged on activity_wakes(workspace_id,merged_into);
create index activity_room on activity_wakes(workspace_id,room_id,source_id) where room_id is not null;

-- Enqueue with the original transaction. No sequence cursor, historical scan or replay on import enable.
create function activity_event() returns trigger language plpgsql as $$
declare recipient text; related uuid; parent uuid; original uuid:=new.id; sender uuid:=new.actor_id;
begin
 if new.data->>'schemaVersion' is distinct from '2' or new.issue_id is null or new.data->>'migrating'='true' or new.data->>'suppressed'='true' or
   not exists(select from issues i where i.id=new.issue_id and i.fields#>'{jira,automation}' is distinct from 'false'::jsonb) then return null; end if;
 if new.action='bot.wake' then
   recipient:=new.data->>'toId';
   -- Rules can relay a mention, handoff or review. Reuse its original identity and event key.
   if new.data ? 'source' then
     select e.id,e.actor_id into original,sender from events e where e.id::text=new.data->>'source'
      and e.issue_id=new.issue_id and e.data->>'schemaVersion'='2' and e.action not like 'import.%';
     if not found then return null; end if;
   end if;
   select id,last_id into related,parent from activity_chains where id::text=new.data->>'chainId' and scope_id=new.issue_id;
 elsif new.action='issue.assigned' then recipient:=new.data->>'assigneeId';
 elsif new.action='issue.updated' then recipient:=new.data->>'assigneeId';
 else select data->>'toId' into recipient from records where id::text=new.data->>'recordId' and issue_id=new.issue_id;
 end if;
 insert into activity_wakes(bot_id,actor_id,project_id,issue_id,source,source_id,due_at,chain_id,parent_id)
 select actor_id,sender,new.project_id,new.issue_id,new.action,original,
   clock_timestamp()+case new.data->>'priority' when 'urgent' then interval '0 seconds' when 'low' then interval '60 seconds' else interval '10 seconds' end,related,parent
 from bots where actor_id::text=recipient and actor_id<>sender and kind='ordinary' and state='active'
 on conflict do nothing;
 return null;
end $$;
create trigger activity_event after insert on events for each row when(new.action in
 ('bot.wake','issue.assigned','issue.updated','record.handoff','record.submission','record.decision','record.help')) execute function activity_event();

-- Only routing metadata leaves a private room. Withdrawal invalidates even already delivered requests.
create function activity_chat() returns trigger language plpgsql as $$
begin
 if new.state<>'complete' or new.resolved then
   update activity_wakes set state='queued',merged_into=null where state='merged' and merged_into in
     (select id from activity_wakes where room_id=new.room_id and source_id=new.id and state in ('ready','paused'));
   update activity_wakes set state='stale' where room_id=new.room_id and source_id=new.id and state in ('queued','ready','paused','merged');
 else
   insert into activity_wakes(bot_id,actor_id,project_id,room_id,source,source_id,due_at)
   select b.actor_id,new.actor_id,r.project_id,new.room_id,'chat',new.id,clock_timestamp()+interval '1 second'
   from bots b join chat_rooms r on r.id=new.room_id where b.actor_id=any(new.wake_ids) and b.actor_id<>new.actor_id
     and b.kind='ordinary' and b.state='active' on conflict do nothing;
 end if;
 return null;
end $$;
create trigger activity_chat after insert or update of state,resolved on chat_messages for each row execute function activity_chat();

create table activity_flows (
 workspace_id uuid not null default tenant(),primary_id uuid not null,bot_id uuid not null,project_id uuid not null,
 stages jsonb not null,stage int not null default 0,state text not null,results uuid[] not null default '{}',
 checked_at timestamptz not null default now(), primary key(workspace_id,primary_id), foreign key(workspace_id,primary_id) references runs(workspace_id,id) on delete cascade,
 foreign key(workspace_id,bot_id) references bots, foreign key(workspace_id,project_id) references projects(workspace_id,id)
);
-- Delivery still owns every lease, configuration snapshot, reconciliation and slot. Enforce the optional plan at admission.
create function activity_helper() returns trigger language plpgsql as $$
declare f activity_flows; node jsonb;
begin
 select * into f from activity_flows where primary_id=(new.data->>'primaryId')::uuid for update;
 if not found then return new; end if;
 node:=f.stages->f.stage;
 if f.state<>'running' or f.bot_id<>new.actor_id or not (node->'agentIds' ? (new.data->>'agentId'))
   or exists(select from au_controls where paused and (project_id is null or project_id=f.project_id))
   or not exists(select from activity_policies p where p.bot_id=f.bot_id and p.project_id=f.project_id and level>=2)
   or (select count(*)>=(node->>'retries')::int+1 or coalesce(bool_or(status<>'failed'),false)
       from runs where data->>'primaryId'=f.primary_id::text and data->>'stage'=f.stage::text and data->>'agentId'=new.data->>'agentId')
 then raise exception 'STAGE_DENIED' using errcode='42501'; end if;
 new.data:=new.data||jsonb_build_object('stage',f.stage);
 return new;
end $$;
create trigger activity_helper before insert on runs for each row when(new.data ? 'primaryId') execute function activity_helper();
create function activity_submit() returns trigger language plpgsql as $$
begin
 if exists(select from activity_flows where primary_id::text=new.data->>'runId' and state<>'complete') then
  raise exception 'FLOW_INCOMPLETE' using errcode='23505';
 end if;
 return new;
end $$;
create trigger activity_submit before insert on records for each row when(new.kind='submission') execute function activity_submit();

-- A subsequent regrant cannot resurrect outstanding requests.
create function activity_revoke() returns trigger language plpgsql as $$
begin
 if tg_table_name='members' then
  update activity_wakes set state='stale',reason='revoked' where (new.actor_id in (actor_id,bot_id) or chain_id in(select id from activity_chains where initiator=new.actor_id)) and state in ('queued','ready','paused','blocked');
 else
  update activity_wakes set state='stale',reason='revoked' where project_id=new.project_id and (new.actor_id in (actor_id,bot_id) or chain_id in(select id from activity_chains where initiator=new.actor_id)) and state in ('queued','ready','paused','blocked');
 end if;
 return null;
end $$;
create trigger activity_member_revoke after update of status,role on members for each row when(new.status<>'active' or new.role not in ('admin','member')) execute function activity_revoke();
create trigger activity_project_revoke after insert or update on project_roles for each row when(new.role='none') execute function activity_revoke();

-- Imported updates can invalidate earlier live work. Never retain a wake to replay when import mode ends.
create function activity_issue_change() returns trigger language plpgsql as $$
begin
 if new.fields#>'{jira,automation}'='false'::jsonb or new.status in ('Done','Canceled') or old.assignee_id is distinct from new.assignee_id then
  update activity_wakes set state='stale' where issue_id=new.id and state in ('ready','queued','blocked','paused');
 end if;
 return null;
end $$;
create trigger activity_issue_change after update of fields,status,assignee_id on issues for each row execute function activity_issue_change();
