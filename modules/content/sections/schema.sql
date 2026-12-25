alter table content_revisions add column revision_id uuid not null default uuidv7(), add unique(workspace_id,revision_id);
create table content_sections(
  workspace_id uuid not null default tenant(), revision_id uuid not null, ordinal smallint not null,
  project_id uuid not null, document jsonb not null,
  primary key(workspace_id,revision_id,ordinal),
  foreign key(workspace_id,revision_id) references content_revisions(workspace_id,revision_id) on delete cascade,
  foreign key(workspace_id,project_id) references projects(workspace_id,id) on delete cascade
);
create policy section_access on content_sections as restrictive to app using (
  exists(select from projects where id=content_sections.project_id) and
  exists(select from content_revisions where revision_id=content_sections.revision_id)
) with check (
  exists(select from projects where id=content_sections.project_id) and
  exists(select from content_revisions c where c.revision_id=content_sections.revision_id and
    (exists(select from records r where r.id=c.record_id and r.actor_id=principal()) or
     exists(select from chat_messages m where m.room_id=c.room_id and m.id=c.message_id and m.actor_id=principal())))
);

-- Only visible sections can contribute to the response, even to its size or ordering.
create function visible_content(r content_revisions) returns jsonb language sql stable security invoker as $$
 select r.document || case when count(*)=0 then '{}'::jsonb else
   jsonb_build_object('sections',jsonb_agg(jsonb_build_object('projectId',s.project_id,'content',s.document) order by s.ordinal)) end
 from content_sections s where s.revision_id=r.revision_id
$$;
