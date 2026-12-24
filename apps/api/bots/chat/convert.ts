import { createHash } from 'node:crypto'
import { type Chat, conversion } from '../../../../packages/operations/chat.ts'
import { type Context, fail, project } from '../../core.ts'

export async function convert(c: Context, chat: Chat) {
  const { messageIds, projectId, drafts, confirmation } = conversion.parse(c.body)
  if (chat.projectId && chat.projectId !== projectId) fail(403, 'CHAT_SCOPE_MISMATCH')
  await project(c, projectId)
  const { rows: sources } = await c.db.query<{ id: string; version: number; actor_id: string }>(
    `select id,version,actor_id from chat_messages
    where room_id=$1 and id=any($2) and state='complete' and record_id is null and body is not null order by id`,
    [chat.id, messageIds],
  )
  if (sources.length !== messageIds.length) fail(409, 'CHAT_SOURCE_CHANGED')
  const { rows: audience } = await c.db.query<{ id: string; role: string }>(
    `select m.actor_id as id,m.role from members m left join bots b using(workspace_id,actor_id)
    where m.status='active' and m.role in ('member','admin','viewer') and (m.type='human' or b.kind='ordinary' and b.state='active')
    and not exists(select from project_roles p where p.actor_id=m.actor_id and p.project_id=$1 and p.role='none')
    order by m.actor_id for share of m`,
    [projectId],
  )
  const audienceIds = audience.map((a) => a.id)
  if (chat.participantIds.some((id) => !audienceIds.includes(id))) fail(403, 'CHAT_RECIPIENT_DENIED')
  // Only a human author can explicitly release their own summary to a wider audience.
  if (
    audienceIds.some((id) => !chat.participantIds.includes(id)) &&
    (c.actor.type !== 'human' || sources.some((m) => m.actor_id !== c.actor.id))
  )
    fail(403, 'CHAT_SHARING_DENIED')
  for (const d of drafts) {
    if (d.assigneeId && !audience.some((a) => a.id === d.assigneeId && a.role !== 'viewer'))
      fail(422, 'INVALID_ASSIGNEE')
    if (d.parentId && (await c.issue(d.parentId)).projectId !== projectId) fail(403, 'CHAT_SCOPE_MISMATCH')
  }
  const { rows: matches } = await c.db.query(
    `select id from issues where project_id=$1 and lower(title)=any($2) order by id`,
    [projectId, drafts.map((d) => d.title.toLowerCase())],
  )
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([chat.id, sources, projectId, drafts, audience, matches]))
    .digest('hex')
  if (!confirmation) {
    const {
      rows: [row],
    } = await c.db.query(`insert into confirmations(action,fingerprint) values('chat.convert',$1) returning id`, [
      fingerprint,
    ])
    return { confirmation: row.id, audienceIds, duplicates: matches.length }
  }
  const used = await c.db.query(
    `delete from confirmations where id=$1 and action='chat.convert' and fingerprint=$2 and expires_at>clock_timestamp()`,
    [confirmation, fingerprint],
  )
  if (!used.rowCount) fail(409, 'CHAT_CONFIRMATION_STALE')
  const issueIds: string[] = []
  for (const d of drafts) {
    const issue = await c.create({ ...d, projectId })
    issueIds.push(issue.id)
    await c.db.query(`insert into chat_sources(room_id,message_id,issue_id) select $1,unnest($2::uuid[]),$3`, [
      chat.id,
      messageIds,
      issue.id,
    ])
  }
  const {
    rows: [row],
  } = await c.db.query(
    `update chat_rooms set cursor=cursor+$2,last_activity=clock_timestamp() where id=$1 returning cursor`,
    [chat.id, messageIds.length],
  )
  await c.db.query(
    `update chat_messages m set changed=$3-s.n::int+1 from unnest($2::uuid[]) with ordinality as s(id,n) where m.room_id=$1 and m.id=s.id`,
    [chat.id, messageIds, row.cursor],
  )
  return { issueIds }
}
