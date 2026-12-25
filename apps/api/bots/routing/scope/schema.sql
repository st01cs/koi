-- A null epoch retains legacy binding IDs without granting access to any new project.
alter table agent_placements
  add column scope_id uuid,
  add column workspace_scope_until timestamptz,
  add column scope_requested_by uuid,
  add column scope_approved_by uuid,
  add foreign key(workspace_id,scope_requested_by) references members,
  add foreign key(workspace_id,scope_approved_by) references members,
  add check(workspace_scope_until is null or
    (not manual and scope_id is not null and scope_requested_by is not null and scope_approved_by is not null));

alter table onboarding_requests
  add column project_approver_id uuid,
  add foreign key(workspace_id,project_approver_id) references members;

-- Keep expired and revoked bindings in the unique key. Reports must never refill them.
alter table routing_bindings
  add column scope_id uuid,
  add column scope_position int,
  add unique(workspace_id,scope_id,project_id);
