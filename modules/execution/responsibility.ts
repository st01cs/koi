import { z } from 'zod'
import { fail, type Context, type Register } from '../../apps/api/core.ts'
import type { Issue } from '../../packages/contracts/index.ts'
import {
  capable,
  checkVersion,
  completeTask,
  isAdmin,
  member,
  parse,
  terminal,
  text,
  uuid,
  version,
  type Member,
} from './common.ts'

export async function expire(c: Context, issueId?: string) {
  const { rows } = await c.db.query(
    `with expired as (
    select id from runs where workspace_id=$1 and ($2::uuid is null or issue_id=$2)
    and status='running' and lease_until<=clock_timestamp() order by lease_until limit 100
    for update ${issueId ? '' : 'skip locked'})
    update runs set status='lost',updated_at=clock_timestamp() where workspace_id=$1 and id in (select id from expired)
    returning id,issue_id`,
    [c.workspace.id, issueId ?? null],
  )
  for (const row of rows) await c.event('run.lost', row.issue_id, { runId: row.id })
}

export async function assign(c: Context, issue: Issue, actorId: string | null, action: string, reason?: string) {
  if (terminal(issue)) fail(409, 'ISSUE_CLOSED')
  if (issue.assigneeId && issue.assigneeId !== actorId) {
    await expire(c, issue.id)
    const { rows } = await c.db.query(
      `update runs set status='canceled',lease_until=clock_timestamp(),updated_at=clock_timestamp()
      where workspace_id=$1 and issue_id=$2 and status in ('running','suspended') returning id`,
      [c.workspace.id, issue.id],
    )
    for (const run of rows) await c.event('run.canceled', issue.id, { runId: run.id, reason: action })
    const stale = await c.db.query(
      `update records set data=data || '{"status":"superseded"}',updated_at=clock_timestamp()
      where workspace_id=$1 and issue_id=$2 and kind='handoff' and data->>'status'='open' returning id`,
      [c.workspace.id, issue.id],
    )
    for (const task of stale.rows) await completeTask(c, { ...task, issueId: issue.id })
  }
  const result = await c.db.query(
    `update issues set assignee_id=$3,assignment=$4,version=version+1,updated_at=clock_timestamp()
    where workspace_id=$1 and id=$2 and version=$5`,
    [c.workspace.id, issue.id, actorId, actorId ? 'accepted' : 'unassigned', issue.version],
  )
  if (!result.rowCount) fail(409, 'VERSION_CONFLICT')
  await c.event('issue.assigned', issue.id, {
    action,
    assigneeId: actorId,
    previousId: issue.assigneeId,
    reason,
  })
  return c.issue(issue.id)
}
export function eligible(m: Member, issue: Issue) {
  if (!capable(m, issue)) fail(403, 'CAPABILITY_REQUIRED')
  if (!m.capacity) fail(409, 'AT_CAPACITY')
}
export async function claim(c: Context, issue: Issue, m: Member) {
  if (issue.assigneeId || issue.assignment !== 'unassigned') fail(409, 'ALREADY_ASSIGNED')
  eligible(m, issue)
  return assign(c, issue, c.actor.id, 'claim')
}
function respond(c: Context, issue: Issue, m: Member, action: 'accept' | 'decline' | 'release', reason?: string) {
  if (issue.assigneeId !== c.actor.id) fail(403, 'NOT_ASSIGNEE')
  if (issue.assignment !== (action === 'release' ? 'accepted' : 'pending')) fail(409, 'ASSIGNMENT_CONFLICT')
  if (action === 'decline' && !reason) fail(400, 'REASON_REQUIRED')
  if (action === 'accept') eligible(m, issue)
  return assign(c, issue, action === 'accept' ? c.actor.id : null, action, reason)
}
export async function acceptAssignment(c: Context, issue: Issue): Promise<Issue> {
  return respond(c, issue, await member(c), 'accept')
}
export function responsibility(add: Register) {
  add('POST', '/actors/:id/capacity', async (c) => {
    const id = parse(uuid, c.params.id)
    const { capacity } = parse(z.object({ capacity: z.int().min(0).max(100) }), c.body)
    if (id !== c.actor.id && !isAdmin(c, await member(c))) fail(403, 'FORBIDDEN')
    await member(c, id, 'exclusive')
    await c.db.query(
      'update members set capacity=$3,updated_at=clock_timestamp() where workspace_id=$1 and actor_id=$2',
      [c.workspace.id, id, capacity],
    )
    await c.event('actor.capacity', null, { actorId: id, capacity })
    return { actorId: id, capacity }
  })
  for (const action of ['claim', 'accept', 'decline', 'release'] as const)
    add('POST', `/issues/:ref/${action}`, async (c) => {
      const issue = await c.issue(parse(z.string().min(1), c.params.ref), true)
      const m = await member(c)
      const input = parse(z.object({ reason: text.optional(), version }), c.body)
      checkVersion(issue, input.version)
      if (action === 'claim') return claim(c, issue, m)
      return respond(c, issue, m, action, input.reason)
    })
}
