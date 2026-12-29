import { z } from 'zod'
import { type Register, type Context, fail, project } from '../../core.ts'
import { bot } from '../access.ts'
import type { Overview } from '../../../../packages/operations/activity.ts'
import { savePolicy, assignmentStatus } from './assignment/policy.ts'
import { processAssignments } from './assignment/worker.ts'
import { createSchedule, controlSchedule, dueChecks } from './schedules.ts'
import { request, respond, dueWakes, recover } from './wakes.ts'
import { planFlow, confirmFlow, progressFlows } from './flows.ts'

async function subject(c: Context, mode: 'admin' | 'self' | 'read') {
  if (mode === 'admin' && (!c.admin || c.actor.type !== 'human')) fail(403, 'HUMAN_ADMIN_REQUIRED')
  const b = await bot(
    c,
    c.params.botId!,
    mode === 'self' || (mode === 'read' && c.actor.type === 'bot') ? 'self' : 'manage',
  )
  if (b.kind !== 'ordinary') fail(403, 'BOT_UNAVAILABLE')
  return b.id
}
async function overview(c: Context): Promise<Overview> {
  const botId = await subject(c, 'read'),
    projectId = z.uuid().parse(c.query.projectId)
  await project(c, projectId)
  const args = [botId, projectId]
  const p = (
    await c.db.query(
      `select level,daily_creates,assignment_mode from activity_policies where bot_id=$1 and project_id=$2`,
      args,
    )
  ).rows[0]
  const schedules = (
    await c.db.query(
      `select id,spec,enabled,next_at as "nextAt",last_at as "lastAt",last_result as "lastResult",used from activity_schedules where bot_id=$1 and project_id=$2 order by enabled desc,id desc limit 32`,
      args,
    )
  ).rows
  const checks = (
    await c.db.query(
      `select a.id,s.spec->>'task' as task,a.result,a.count,a.created_at as "createdAt" from activity_checks a join activity_schedules s on s.id=a.schedule_id where s.bot_id=$1 and s.project_id=$2 order by a.id desc limit 32`,
      args,
    )
  ).rows
  const wakes = (
    await c.db.query(
      `select w.id,w.source,w.source_id as "sourceId",w.parent_id as "parentId",w.actor_id as "actorId",ch.depth,ch.rounds,ch.derived,ch.idle,w.issue_id as "issueId",w.state,w.chain_id as "chainId",coalesce(ch.reason,w.reason) as reason,w.due_at as "dueAt",w.run_id as "runId",
   (select count(*)::int from activity_wakes m where m.merged_into=w.id) as merged
   from activity_wakes w left join activity_chains ch on ch.id=w.chain_id where w.bot_id=$1 and w.state<>'merged'
    and (w.project_id=$2 or (w.room_id is not null and w.project_id is null)) and (w.room_id is null or exists(select from chat_rooms where id=w.room_id))
    order by w.id desc limit 100`,
      args,
    )
  ).rows
  const flows = (
    await c.db.query(
      `select primary_id as "primaryId",stages,stage,state,results from activity_flows where bot_id=$1 and project_id=$2 order by primary_id desc limit 32`,
      args,
    )
  ).rows
  return {
    assignmentMode: p?.assignment_mode ?? 'notify',
    level: p?.level ?? 1,
    dailyCreates: p?.daily_creates ?? 0,
    schedules,
    checks,
    wakes,
    flows,
  }
}
// Onboarding already holds the Bot lock. Preserve unrelated project limits and higher autonomy levels.
export async function enableAssignmentExecution(
  c: Context,
  { projectId, includePending }: { projectId: string; includePending: boolean },
) {
  const botId = await subject(c, 'admin')
  const current = (
    await c.db.query(`select level,daily_creates from activity_policies where bot_id=$1 and project_id=$2 for update`, [
      botId,
      projectId,
    ])
  ).rows[0]
  return savePolicy(c, botId, {
    projectId,
    assignmentMode: 'execute',
    includePending,
    level: Math.max(2, current?.level ?? 1),
    dailyCreates: current?.daily_creates ?? 0,
  })
}
export function register(add: Register) {
  const root = '/bots/:botId/activity'
  add('GET', root, overview)
  add('GET', '/issues/:ref/assignment-status', assignmentStatus)
  add('PUT', root + '/policy', async (c) => savePolicy(c, await subject(c, 'admin')))
  add('POST', root + '/schedules', async (c) => createSchedule(c, await subject(c, 'admin')))
  add('POST', root + '/schedules/:id', async (c) => controlSchedule(c, await subject(c, 'admin')))
  add('POST', root + '/wake', async (c) => request(c, (await bot(c, c.params.botId!)).id))
  add('POST', root + '/respond', async (c) => respond(c, await subject(c, 'self')))
  add('POST', root + '/chains/:id/resume', async (c) => recover(c, await subject(c, 'admin')))
  add('POST', root + '/flow', async (c) => planFlow(c, await subject(c, c.actor.type === 'human' ? 'admin' : 'self')))
  add('POST', root + '/flow/:id/confirm', async (c) => confirmFlow(c, await subject(c, 'admin')))
}
export async function tick(c: Context) {
  if (c.migrating || !c.workspace.botModel) return
  if (
    c.admin ||
    c.actor.type !== 'bot' ||
    c.actor.role !== 'member' ||
    !(
      await c.db.query(
        `select from bots b join members m using (workspace_id,actor_id) where actor_id=principal() and actor_id=$1 and b.kind='automation' and b.state='active' and m.status='active' and m.role='member'`,
        [c.actor.id],
      )
    ).rowCount
  )
    fail(403, 'AUTOMATION_BOT_REQUIRED')
  if (
    !(await c.db.query(`select pg_try_advisory_xact_lock(hashtextextended(tenant()::text,7)) as acquired`)).rows[0]
      .acquired
  )
    return
  await dueWakes(c)
  await processAssignments(c)
  await dueChecks(c)
  await progressFlows(c)
}
