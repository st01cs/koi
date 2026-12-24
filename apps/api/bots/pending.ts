import { z } from 'zod'
import type { Context } from '../core.ts'
import { homeAccess } from '../../../packages/operations/home.ts'
import type { Pending } from '../../../packages/contracts/index.ts'

// Project and record visibility comes from the same RLS context as each original operation.
// This is a projection, never a second approval or a cached copy of the message body.
export async function pending(c: Context) {
  const offset = z.coerce.number().int().min(0).default(0).parse(c.query.offset)
  const limit = z.coerce.number().int().min(1).max(500).default(100).parse(c.query.limit)
  const { db, actor } = c,
    ownerId = actor.id
  const admin = actor.type === 'human' && c.admin
  const items: Pending[] = []
  const records = await db.query(
    `select r.id,r.kind,r.actor_id,r.data,r.created_at,i.id issue_id,i.key,i.title,i.project_id from records r join issues i on i.id=r.issue_id
 where r.data->>'status'='open' and r.kind in ('decision','blocker','handoff','approval','submission','tool_request')
 and (r.data->>'toId'=principal()::text or (r.data->>'toId' is null and ($1 or i.assignee_id=principal()) and r.kind in ('decision','blocker','approval')))
 and (r.kind<>'approval' or ($1 and r.actor_id<>principal()))
 and (r.kind<>'submission' or r.data->>'revision'=i.revision::text)
 and (r.kind<>'handoff' or r.data->>'version'=i.version::text)
 and (r.kind<>'tool_request' or ($1 and (r.data->>'expiresAt')::timestamptz>now() and exists(select from runs t where t.id::text=r.data->>'runId' and t.status='running' and t.lease_until>now())))`,
    [admin],
  )
  for (const row of records.rows) {
    const review = row.kind === 'submission',
      tool = row.kind === 'tool_request'
    items.push({
      id: row.id,
      kind: review ? 'review' : row.kind,
      title: `${row.key} · ${row.title}`,
      status: 'open',
      actorId: row.actor_id,
      ownerId,
      issueId: row.issue_id,
      projectId: row.project_id,
      createdAt: row.created_at.toISOString(),
      source: review
        ? `/submissions/${row.id}/review`
        : tool
          ? `/delivery/approvals/${row.id}`
          : `/records/${row.id}/resolve`,
      actions: review ? ['approve', 'changes'] : tool ? ['once', 'run', 'deny'] : ['resolve'],
      ...(tool
        ? { botId: row.actor_id, expiresAt: row.data.expiresAt, risk: row.data.risk, version: row.data.version }
        : {}),
    })
  }
  if (actor.type === 'human' && actor.role !== 'viewer') {
    const proposals = await db.query(
      `select p.*,m.name from bot_home_proposals p join bots b on b.actor_id=p.bot_id join members m on m.actor_id=p.bot_id
 where p.decision is null and b.state<>'archived' and ($1 or principal()=any(b.maintainer_ids))`,
      [admin],
    )
    for (const row of proposals.rows) {
      if (!row.changes.every((f: { path: string }) => homeAccess(f.path, admin) !== 'denied')) continue
      items.push({
        id: row.id,
        kind: 'home',
        title: row.name,
        status: 'pending',
        actorId: row.actor_id,
        ownerId,
        botId: row.bot_id,
        createdAt: row.created_at.toISOString(),
        source: `/bots/${row.bot_id}/home/review`,
        actions: ['approve', 'reject'],
      })
    }
  }
  if (admin) {
    const candidates = await db.query(`select q.*,m.name from (
 select 'memory' as kind,id,project_id,actor_id,bot_id,version,created_at from bot_memories where visibility='bot' and state in ('candidate','disputed') and (expires_at is null or expires_at>now())
 union all select 'skill',id,project_id,actor_id,bot_id,version,created_at from bot_skills where state='pending' and actor_id<>principal()
 ) q join bots b on b.actor_id=q.bot_id join members m on m.actor_id=q.bot_id where b.state<>'archived' and m.role<>'none' and not exists(select from project_roles p where p.actor_id=q.bot_id and p.project_id=q.project_id and p.role='none')`)
    for (const row of candidates.rows) {
      const skill = row.kind === 'skill'
      items.push({
        id: row.id,
        kind: row.kind,
        title: row.name,
        status: 'pending',
        actorId: row.actor_id,
        ownerId,
        projectId: row.project_id,
        botId: row.bot_id,
        version: row.version,
        createdAt: row.created_at.toISOString(),
        source: `/bots/${row.bot_id}/${skill ? 'skills' : 'memory'}/${row.id}`,
        actions: skill ? ['approve', 'reject'] : ['confirm', 'archive'],
      })
    }
  }
  const assigned = await db.query(
    `select i.*, (select actor_id from events e where e.issue_id=i.id and e.action='issue.assigned' order by e.seq desc limit 1) as requester from issues i where assignee_id=principal() and assignment='pending' and status not in ('Done','Canceled')`,
  )
  for (const row of assigned.rows)
    items.push({
      id: row.id,
      kind: 'assignment',
      title: `${row.key} · ${row.title}`,
      status: 'pending',
      actorId: row.requester ?? ownerId,
      ownerId,
      issueId: row.id,
      projectId: row.project_id,
      version: row.version,
      createdAt: row.updated_at.toISOString(),
      source: `/issues/${row.id}`,
      actions: ['accept', 'decline'],
    })
  if (actor.role === 'viewer')
    for (const item of items) {
      item.reason = 'READ_ONLY'
      item.actions = []
    }
  items.sort(
    (a, b) =>
      Number(a.kind === 'assignment') - Number(b.kind === 'assignment') ||
      b.createdAt.localeCompare(a.createdAt) ||
      a.id.localeCompare(b.id),
  )
  return { items: items.slice(offset, offset + limit), total: items.length }
}
