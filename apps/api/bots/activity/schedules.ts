import { z } from 'zod'
import { schedule, control, type Schedule } from '../../../../packages/operations/activity.ts'
import { type Context, fail, project, readiness } from '../../core.ts'
import { day, defer, inside, next } from './calendar.ts'

// The invoker's project RLS still applies. These additional checks only narrow it.
export async function allowed(...args: Parameters<typeof activityAccess>) {
  return (await activityAccess(...args)) === 'allowed'
}
export async function activityAccess(
  c: Context,
  botId: string,
  projectId: string | null,
  source: string,
  activityId?: string,
) {
  const access = (
    await c.db.query(
      `select b.state='active'
      and not exists(select from au_controls where paused and (project_id is null or project_id=$2))
      and not exists(select from delivery_stops where stopped and (scope='workspace' or (scope='project' and target_id=$2)
        or (scope='bot' and target_id in ($1,$3)) or (scope='activity' and target_id=$4))) as enabled
    from bots b join members m using (workspace_id,actor_id)
    join members a on a.actor_id=$3 and a.status='active' and a.role in ('member','admin')
    where b.actor_id=$1 and b.kind='ordinary' and m.status='active' and m.role='member'
      and ($2::uuid is null or exists(select from projects where id=$2))
      and not exists(select from project_roles where project_id=$2 and actor_id in ($1,$3,principal()) and role='none')`,
      [botId, projectId, source, activityId],
    )
  ).rows[0]
  return !access ? 'denied' : access.enabled ? 'allowed' : 'paused'
}

type Job = {
  id: string
  bot_id: string
  project_id: string
  owner_id: string
  spec: Schedule
  used: number
  used_day: string
  next_at: Date | null
  enabled: boolean
  last_result: string | null
}
export async function createSchedule(c: Context, botId: string) {
  const spec = schedule.parse(c.body)
  await project(c, spec.projectId)
  if (!(await allowed(c, botId, spec.projectId, c.actor.id))) fail(403, 'ACTIVITY_DENIED')
  if (spec.window && spec.window.start === spec.window.end) fail(422, 'INVALID_WINDOW')
  const nextAt = next(spec, Date.now())
  if (!nextAt) fail(422, 'SCHEDULE_IN_PAST')
  const {
    rows: [row],
  } = await c.db.query(
    `insert into activity_schedules(bot_id,project_id,spec,next_at) values($1,$2,$3,$4) returning id`,
    [botId, spec.projectId, spec, nextAt],
  )
  await c.event('activity.scheduled', null, { projectId: spec.projectId, botId, scheduleId: row.id })
  return { id: row.id, nextAt }
}
export async function controlSchedule(c: Context, botId: string) {
  const { action } = control.parse(c.body)
  const job = (
    await c.db.query<Job>(
      `select * from activity_schedules where id=$1 and bot_id=$2 and project_id in(select id from projects) for update`,
      [z.uuid().parse(c.params.id), botId],
    )
  ).rows[0]
  if (!job) fail(404, 'SCHEDULE_NOT_FOUND')
  if (action === 'now') {
    if (!job.enabled) fail(409, 'SCHEDULE_PAUSED')
    return check(c, job, true)
  }
  const enabled = action === 'resume'
  if (enabled && !(await allowed(c, botId, job.project_id, c.actor.id, job.id))) fail(403, 'ACTIVITY_DENIED')
  const due = enabled ? next(job.spec, Date.now()) : null
  if (enabled && !due) fail(409, 'SCHEDULE_IN_PAST')
  await c.db.query(
    `update activity_schedules set enabled=$2,next_at=$3,owner_id=case when $2 then principal() else owner_id end where id=$1`,
    [job.id, enabled, due],
  )
  await c.event('activity.' + action, null, { projectId: job.project_id, botId, scheduleId: job.id })
  return { enabled, nextAt: due }
}

// A check is deterministic. It reads a capped set of current items and never takes a Run lease.
async function inspect(c: Context, job: Job) {
  const { spec, bot_id, project_id } = job
  const { rows } = await c.db.query(
    `with current_items as (
    select i.id,${readiness},exists(select from records r where r.issue_id=i.id and r.kind='submission' and r.data->>'status'='open' and r.data->>'toId'=$2::text) as review
    from issues i where i.project_id=$1 and i.status not in ('Done','Canceled')
      and ($3='review' or i.assignee_id=$2::uuid) and i.fields#>'{jira,automation}' is distinct from 'false'::jsonb
      and (not (i.fields ? 'jira') or exists(select from events e where e.issue_id=i.id and e.data->>'schemaVersion'='2'
        and e.action in ('issue.assigned','issue.updated','issue.transitioned','bot.wake')))
 ) select id from current_items where case $3 when 'blocked' then not ready when 'review' then review else ready end limit 100`,
    [project_id, bot_id, spec.task],
  )
  return rows.length
}
async function check(c: Context, job: Job, manual = false) {
  const { spec, bot_id: botId, project_id: projectId, id } = job
  const now = Date.now(),
    localDay = day(now, spec.zone)
  const used = job.used_day === localDay ? job.used : 0
  let count = 0,
    result: string
  if (
    !(await allowed(c, botId, projectId, job.owner_id, id)) ||
    !(await c.db.query(`select from members where actor_id=$1 and type='human' and role='admin'`, [job.owner_id]))
      .rowCount
  )
    result = 'denied'
  else if (!manual && spec.missed === 'skip' && now - job.next_at!.getTime() > 60000) result = 'missed'
  else if (!inside(spec, now)) result = 'rest'
  else if (used >= spec.dailyLimit) result = 'budget'
  else {
    const timeout = (await c.db.query('show statement_timeout')).rows[0].statement_timeout
    await c.db.query('savepoint activity_check')
    try {
      await c.db.query(`select set_config('statement_timeout',$1,true)`, [spec.maxSeconds + 's'])
      count = await inspect(c, job)
      result = count ? 'attention' : 'idle'
    } catch (e) {
      await c.db.query('rollback to savepoint activity_check')
      if ((e as { code?: string }).code !== '57014') throw e
      result = 'timeout'
    }
    await c.db.query('release savepoint activity_check')
    await c.db.query(`select set_config('statement_timeout',$1,true)`, [timeout])
  }
  const charged = ['attention', 'idle', 'timeout'].includes(result)
  const due = manual ? job.next_at : result === 'rest' ? defer(spec, now) : next(spec, now, job.next_at!.getTime())
  await c.db.query(
    `update activity_schedules set used_day=$2,used=$3,last_at=clock_timestamp(),last_result=$4,next_at=$5,enabled=$5::timestamptz is not null where id=$1`,
    [id, localDay, used + Number(charged), result, due],
  )
  const checkId = (
    await c.db.query(`insert into activity_checks(schedule_id,result,count) values($1,$2,$3) returning id`, [
      id,
      result,
      count,
    ])
  ).rows[0].id
  if (result !== job.last_result && ['budget', 'timeout', 'denied', 'attention'].includes(result)) {
    await c.record(
      'notification',
      {
        toId: result === 'attention' ? botId : job.owner_id,
        read: false,
        title: `${spec.task}: ${result}`,
        scheduleId: id,
      },
      null,
      projectId,
    )
  }
  return { id: checkId, result, count, nextAt: due }
}
export async function dueChecks(c: Context) {
  const { rows } = await c.db.query<Job>(
    `select * from activity_schedules where enabled and next_at<=clock_timestamp() and project_id in(select id from projects) order by next_at limit 16 for update skip locked`,
  )
  for (const row of rows) await check(c, row)
}
