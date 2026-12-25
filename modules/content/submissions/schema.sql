alter policy content_owner on content_revisions to app using (
 exists(select from members where actor_id=principal() and status='active' and role<>'none') and (
 exists(select from records r where r.id=content_revisions.record_id and r.kind in ('comment','submission')) or
 exists(select from chat_messages m where m.room_id=content_revisions.room_id and m.id=content_revisions.message_id and m.state='complete'))
) with check (
 exists(select from members where actor_id=principal() and status='active' and role in ('admin','member')) and (
 exists(select from records r where r.id=content_revisions.record_id and r.kind in ('comment','submission') and r.actor_id=principal() and r.content_version=owner_version) or
 exists(select from chat_messages m where m.room_id=content_revisions.room_id and m.id=content_revisions.message_id
   and m.state='complete' and m.actor_id=principal() and m.version=owner_version))
);
