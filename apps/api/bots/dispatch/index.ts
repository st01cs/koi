import { randomBytes } from 'node:crypto'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { startRun } from '../../../../modules/execution/index.ts'
import type { Bot, Issue } from '../../../../packages/contracts/index.ts'
import { runnerPaths } from '../../../../packages/operations/home.ts'
import { disabledVisualComponents, visualGenerationEnabled } from '../../../../packages/operations/visual.ts'
import { type Context, fail, type Register } from '../../core.ts'
import { digest } from '../../routes.ts'
import { scope, tenant } from '../../session.ts'
import { bot } from '../access.ts'
import { assignmentBlock, pending } from '../activity/assignment/policy.ts'
import { needsRework, reworkForLease } from '../activity/rework/index.ts'
import { executionNotes } from '../memory/index.ts'
import { dispatchAllowed } from '../routing/index.ts'

export async function enqueue(
  c: Context,
  issue: Issue,
  owner: Bot,
  bindingId: string,
  { manual, acceptPending, wakeId }: { manual: boolean; acceptPending: boolean; wakeId?: string },
) {
  const version = issue.version
  await c.db.query(
    `delete from bot_dispatches j using routing_bindings b, routing_devices d, routing_connections m
      where j.issue_id=$1 and b.id=j.binding_id and d.id=b.runner_id and m.id=b.connection_id
      and (j.expires_at<=now() or j.issue_version<>$2 or j.bot_id<>$3 or j.binding_generation<>b.generation or
        (j.assignment_wake_id is not null and (j.assignment_wake_id is distinct from $4 or j.binding_id<>$5
          or j.bot_version<>$6 or j.device_generation<>d.generation
          or j.connection_generation<>m.generation or j.config_version<>(select max(version) from agent_config_revisions where agent_id=b.agent_id))))`,
    [issue.id, version, owner.id, wakeId, bindingId, owner.version],
  )
  const job = (
    await c.db.query(
      `insert into bot_dispatches(issue_id,issue_version,bot_version,binding_id,binding_generation,device_generation,connection_generation,config_version,bot_id,requested_by,assignment_wake_id)
 select $1,$2,$3,b.id,b.generation,d.generation,m.generation,(select max(version) from agent_config_revisions where agent_id=b.agent_id),b.bot_id,$7,$8
 from routing_bindings b join agent_placements p on p.agent_id=b.agent_id and p.state='active' join routing_devices d on d.id=b.runner_id join routing_connections m on m.id=b.connection_id
 where b.bot_id=$6 and ($7::uuid is not null or p.background or p.manual) and ${dispatchAllowed} and b.id=$4 and b.project_id=$5 and b.state='active' and not d.revoked and m.state='active'
 and b.valid_until>now() and not exists(select from runs where issue_id=$1 and status in ('running','suspended'))
 on conflict(workspace_id,issue_id) do nothing returning id,expires_at as "expiresAt"`,
      [issue.id, version, owner.version, bindingId, issue.projectId, owner.id, manual ? c.actor.id : null, wakeId],
    )
  ).rows[0]
  if (!job && wakeId) {
    const existing = (await c.db.query('select assignment_wake_id from bot_dispatches where issue_id=$1', [issue.id]))
      .rows[0]
    if (existing?.assignment_wake_id === wakeId) return existing
    if (existing) fail(409, 'MANUAL_DISPATCH')
  }
  if (!job) fail(409, 'DISPATCH_UNAVAILABLE')
  await c.event('dispatch.requested', issue.id, { bindingId, manual, acceptPending, dispatchId: job.id, wakeId })
  return job
}

export function register(add: Register) {
  add('POST', '/issues/:ref/dispatch', async (c) => {
    const { bindingId, version, manual, acceptPending } = z
      .strictObject({
        bindingId: z.uuid(),
        version: z.int().positive(),
        manual: z.boolean().default(false),
        acceptPending: z.boolean().default(false),
      })
      .parse(c.body)
    const issue = await c.issue(c.params.ref!, true)
    if (manual && (!c.admin || c.actor.type !== 'human')) fail(403, 'HUMAN_ADMIN_REQUIRED')
    if (!manual && (acceptPending || c.actor.type !== 'bot' || issue.assigneeId !== c.actor.id))
      fail(403, 'NOT_ACCEPTED')
    const expected = acceptPending ? 'pending' : 'accepted'
    if (!issue.assigneeId || issue.assignment !== expected) fail(403, 'NOT_ACCEPTED')
    if (issue.version !== version) fail(409, 'VERSION_CONFLICT')
    if (!issue.ready) fail(409, 'NOT_READY')
    const owner = await bot(c, issue.assigneeId, manual ? 'manage' : 'self')
    if (owner.state !== 'active') fail(409, 'BOT_UNAVAILABLE')
    if (!manual) {
      const limit = await c.db.query(
        `select p.background and coalesce(d.report->'backgroundAgents' ? p.agent_id::text,false) as background,
        p.daily_runs<=u.daily exhausted from agent_placements p
        join routing_bindings rb using(workspace_id,agent_id,bot_id,runner_id)
        join routing_devices d on d.id=p.runner_id
        cross join lateral profile_load(p.runner_id,p.fingerprint) u
        where p.bot_id=principal() and rb.id=$1 and rb.project_id=$2 and not p.manual`,
        [bindingId, issue.projectId],
      )
      if (limit.rowCount && !limit.rows[0].background) fail(403, 'BACKGROUND_DENIED')
      if (limit.rows[0]?.exhausted) fail(409, 'BUDGET_EXHAUSTED')
    }
    if (
      !acceptPending &&
      (
        await c.db.query(
          `select from issues i join routing_bindings b on b.bot_id=i.assignee_id and b.project_id=i.project_id
         join routing_devices d on d.id=b.runner_id where i.id=$1 and b.id=$2
         and d.report->'supportsRework' is distinct from 'true'::jsonb and ${needsRework}`,
          [issue.id, bindingId],
        )
      ).rowCount
    )
      fail(409, 'REWORK_UNSUPPORTED')
    return enqueue(c, issue, owner, bindingId, { manual, acceptPending })
  })
  add('DELETE', '/issues/:ref/dispatch', async (c) => {
    const issue = await c.issue(c.params.ref!, true)
    if (!c.admin && issue.assigneeId !== c.actor.id) fail(403, 'FORBIDDEN')
    const removed = await c.db.query(
      'delete from bot_dispatches where issue_id=$1 returning issue_version,assignment_wake_id',
      [issue.id],
    )
    if (removed.rowCount) {
      // A manual request can supersede an automatic dispatch. Withdrawing either
      // must not let the next tick start the same pending assignment again.
      const previous = removed.rows[0]
      await c.db.query(
        `update activity_wakes set state='handled',reason='withdrawn' where id in
         (select w.id ${pending} and i.id=$1 and w.state in ('queued','ready','blocked')
          and (w.id=$2 or ($2::uuid is null and i.version=$3)))`,
        [issue.id, previous.assignment_wake_id, previous.issue_version],
      )
      await c.event('dispatch.withdrawn', issue.id)
    }
    return { withdrawn: !!removed.rowCount }
  })
}

// A device can only redeem a version-bound authorization from the Bot or a human admin.
export async function lease(db: PoolClient, workspace: unknown, deviceId: string, body: unknown) {
  const space = z.uuid().parse(workspace)
  const { credential, bindingId } = z
    .strictObject({ credential: z.string().min(32).max(128), bindingId: z.uuid() })
    .parse(body)
  await scope(db, space, '')
  const route = (
    await db.query(
      `select b.bot_id,b.agent_id,b.generation,d.generation as device_version,m.generation as connection_version,
 d.report->'supportsRework'='true'::jsonb as supports_rework
 from routing_devices d join routing_bindings b on d.id=b.runner_id join routing_connections m on m.id=b.connection_id
 join agent_placements p on p.agent_id=b.agent_id and p.bot_id=b.bot_id
 where ${dispatchAllowed} and d.id=$1 and d.credential_digest=$2 and d.valid_until>clock_timestamp() and not d.revoked and b.id=$3 and b.state='active' and b.valid_until>clock_timestamp()`,
      [z.uuid().parse(deviceId), digest(credential), bindingId],
    )
  ).rows[0]
  if (!route) fail(403, 'DEVICE_DENIED')
  const c = await tenant(db, { id: route.bot_id, name: '' }, space)
  if (!c.workspace.botModel || !['member', 'admin'].includes(c.actor.role) || c.actor.type !== 'bot')
    fail(403, 'DEVICE_DENIED')
  const job = (
    await db.query(
      `select j.*,i.assignment from bot_dispatches j join issues i on i.id=j.issue_id join bots b on b.actor_id=j.bot_id
 where j.binding_id=$1 and j.bot_id=principal() and j.expires_at>now() and j.issue_version=i.version and j.bot_version=b.version and b.state='active'
 and ($5 or not ${needsRework})
 and (j.assignment_wake_id is null or exists(select 1 ${pending} and w.id=j.assignment_wake_id and w.issue_id=j.issue_id and w.state='ready'))
 and (j.requested_by is null or exists(select from members h where h.actor_id=j.requested_by and h.type='human' and h.role='admin' and h.status='active'
   and not exists(select from project_roles pr where pr.project_id=i.project_id and pr.actor_id=h.actor_id and pr.role='none')))
 and j.binding_generation=$2 and j.device_generation=$3 and j.connection_generation=$4 order by j.id limit 1 for update of i,j skip locked`,
      [bindingId, route.generation, route.device_version, route.connection_version, !!route.supports_rework],
    )
  ).rows[0]
  if (!job) return { job: null }
  if (job.assignment_wake_id) {
    if (await assignmentBlock(c, job.assignment_wake_id, job.issue_id, 'execute')) return { job: null }
    c.automaticDispatch = true
  }
  const rework = job.assignment === 'accepted' ? await reworkForLease(c, job.issue_id) : undefined
  if (rework && !route.supports_rework) return { job: null }
  c.params = { ref: job.issue_id }
  c.manualDispatch = !!job.requested_by
  c.body = { version: job.issue_version, bindingId, agentId: route.agent_id, credential }
  const run = await startRun(c)
  if (
    !run.data ||
    run.data.configVersion !== job.config_version ||
    run.data?.deviceGeneration !== job.device_generation ||
    run.data?.bindingGeneration !== job.binding_generation ||
    run.data?.connectionGeneration !== job.connection_generation ||
    // A heartbeat can change capability without rotating the device generation. startRun now holds its lock.
    (rework &&
      !(
        await db.query(`select from routing_devices where id=$1 and report->'supportsRework'='true'::jsonb`, [deviceId])
      ).rowCount)
  )
    fail(409, 'DISPATCH_STALE')
  if (job.assignment_wake_id) {
    await db.query(`update activity_wakes set state='handled',run_id=$2,reason=null where id=$1`, [
      job.assignment_wake_id,
      run.id,
    ])
    await c.event('activity.handled', job.issue_id, {
      wakeId: job.assignment_wake_id,
      action: 'execute',
      runId: run.id,
      botId: c.actor.id,
    })
  }
  const token = randomBytes(32).toString('base64url')
  await db.query(
    `insert into credentials(digest,actor_id,space_id,scope,expires_at) select $1,actor_id,tenant(),'run:'||id,lease_until from runs where id=$2`,
    [digest(token), run.id],
  )
  await db.query('delete from bot_dispatches where id=$1', [job.id])
  const files = await db.query(
    `select case when h.path like 'agents/%' then 'INSTRUCTIONS.md' else h.path end as path,h.content,h.version from bot_home_versions h join jsonb_to_recordset($1::jsonb) as s(path text,version int) using(path,version) where h.bot_id=principal() and h.path=any($2)`,
    [JSON.stringify(run.data.home), runnerPaths(route.agent_id, String(run.data.engine))],
  )
  const issue = await c.issue(run.issueId)
  const memories = await executionNotes(c, issue.projectId, run.data.manifest)
  const visual = visualGenerationEnabled(process.env)
  return {
    job: {
      token,
      run,
      issue,
      directives: files.rows,
      memories,
      ...(rework && { rework }),
      visual,
      visualDisabled: visual ? disabledVisualComponents(process.env) : [],
    },
  }
}
