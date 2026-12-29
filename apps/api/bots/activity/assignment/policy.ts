import { policy, type AssignmentStatus } from '../../../../../packages/operations/activity.ts'
import { fail, project, type Context } from '../../../core.ts'
import { currentRework } from '../rework/index.ts'
import { allowed } from '../schedules.ts'

export async function savePolicy(c: Context, botId: string, input = c.body) {
  const data = policy.parse(input)
  const { projectId, assignmentMode, includePending } = data
  await project(c, projectId)
  // Turning automatic work off must still be possible during a pause.
  if (!(await allowed(c, botId, projectId, c.actor.id))) {
    if (
      assignmentMode !== 'notify' ||
      !(
        await c.db.query(
          `select from activity_policies where bot_id=$1 and project_id=$2 and level>=$3 and daily_creates>=$4 for update`,
          [botId, projectId, data.level, data.dailyCreates],
        )
      ).rowCount
    )
      fail(403, 'ACTIVITY_DENIED')
  }
  await c.db.query(
    `insert into activity_policies as p(bot_id,project_id,level,daily_creates,assignment_mode,authorized_by,assignment_since)
     values($1,$2,$3,$4,$5,principal(),case when $6 then '-infinity'::timestamptz else clock_timestamp() end)
     on conflict(workspace_id,bot_id,project_id) do update set level=excluded.level,daily_creates=excluded.daily_creates,
       assignment_mode=excluded.assignment_mode,authorized_by=principal(),
       assignment_since=case when p.assignment_mode=excluded.assignment_mode and not $6 then p.assignment_since else excluded.assignment_since end`,
    [botId, projectId, data.level, data.dailyCreates, assignmentMode, includePending],
  )
  if (assignmentMode !== 'execute') {
    await c.db.query(
      `update activity_wakes set state='stale',reason='revoked' where bot_id=$1 and project_id=$2
       and source='review.changes' and state in ('queued','ready','paused','blocked')`,
      [botId, projectId],
    )
    await c.db.query(
      `delete from bot_dispatches j using activity_wakes w where j.assignment_wake_id=w.id and w.bot_id=$1 and w.project_id=$2`,
      [botId, projectId],
    )
  }
  await c.event('activity.policy', null, { botId, ...data })
  return data
}

// A wake exists only for a live assignment. Reassignment, closure, import or revocation invalidates it.
export const pending = `from activity_wakes w join activity_policies p using(workspace_id,bot_id,project_id)
  join issues i on i.id=w.issue_id and i.assignee_id=w.bot_id and i.project_id=w.project_id
  where ((w.source='issue.assigned' and i.assignment='pending' and i.status not in ('Done','Canceled'))
    or (w.source='review.changes' and p.assignment_mode='execute' and i.status='In Progress' and ${currentRework}))
  and i.fields#>'{jira,automation}' is distinct from 'false'::jsonb
  and p.assignment_mode<>'notify' and w.created_at>=p.assignment_since`

export async function assignmentStatus(c: Context): Promise<AssignmentStatus> {
  const issue = await c.issue(c.params.ref!)
  const row = (
    await c.db.query(
      `select w.reason,w.bot_id,exists(select from bot_dispatches d where d.assignment_wake_id=w.id
    and d.issue_version=i.version and d.expires_at>now()) as dispatched ${pending}
    and i.id=$1 and w.state in ('ready','queued','blocked','paused') order by w.id desc limit 1`,
      [issue.id],
    )
  ).rows[0]
  if (!row) return { status: 'idle', reason: null, botId: null }
  if (row.dispatched && !row.reason) return { status: 'queued', reason: 'AWAITING_PICKUP', botId: row.bot_id }
  return { status: 'waiting', reason: row.reason ?? 'CHECKING', botId: row.bot_id }
}

export async function assignmentBlock(c: Context, wakeId: string, issueId: string, mode: 'execute' | 'accept') {
  const row = (
    await c.db.query(
      `select w.actor_id,w.project_id,p.authorized_by,
    (select initiator from activity_chains where id=w.chain_id and reason is null) initiator,
    exists(select from bot_dispatches j where j.issue_id=i.id and j.issue_version=i.version and j.requested_by is not null and j.expires_at>now()) as manual,
    (select jsonb_build_object('notBefore', r.data->>'notBefore', 'assignOnly',
       r.id>w.source_id and r.data->>'botId'=w.bot_id::text and r.data->>'intent'='assign')
      from records r where r.kind='delivery_intent' and r.issue_id=i.id order by r.id desc limit 1) intent ${pending}
    and w.id=$1 and i.id=$2 and w.bot_id=principal() and w.state='ready' and p.assignment_mode=$3
    and p.level>=case when $3='execute' then 2 else 1 end
    and exists(select from members h where h.actor_id=p.authorized_by and h.type='human' and h.role='admin' and h.status='active')
    for update of i,w skip locked for share of p skip locked`,
      [wakeId, issueId, mode],
    )
  ).rows[0]
  if (!row?.initiator) return 'ACTIVITY_DENIED'
  for (const id of new Set<string>([row.actor_id, row.authorized_by, row.initiator])) {
    if (!(await allowed(c, c.actor.id, row.project_id, id, wakeId))) return 'ACTIVITY_DENIED'
  }
  if (row.manual) return 'MANUAL_DISPATCH'
  if (mode === 'execute' && row.intent?.assignOnly) return 'ASSIGN_ONLY'
  if (mode === 'execute' && row.intent?.notBefore && Date.parse(row.intent.notBefore) > Date.now()) return 'TOO_EARLY'
  return null
}
