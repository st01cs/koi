alter table activity_policies
  add column assignment_mode text not null default 'notify',
  add column assignment_since timestamptz not null default 'infinity',
  add column authorized_by uuid,
  add foreign key(workspace_id,authorized_by) references members,
  add check(assignment_mode='notify' or (authorized_by is not null and
    ((assignment_mode='accept' and level>=1) or (assignment_mode='execute' and level>=2))));

-- Only explicit policy authorization may turn a pending assignment into a background run.
alter table bot_dispatches
  add column assignment_wake_id uuid,
  add foreign key(workspace_id,assignment_wake_id) references activity_wakes on delete cascade,
  add check(assignment_wake_id is null or requested_by is null);

alter table activity_wakes add column retry_at timestamptz;
create index assignment_retry on activity_wakes(workspace_id,coalesce(retry_at,due_at),id)
  where source='issue.assigned' and state='ready';
create unique index assignment_dispatch on bot_dispatches(workspace_id,assignment_wake_id) where assignment_wake_id is not null;
