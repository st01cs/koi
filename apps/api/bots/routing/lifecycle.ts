import { z } from 'zod'
import type { PoolClient } from 'pg'
import { agentAction, linkAction } from '../../../../packages/operations/onboarding.ts'
import { fail, project, type Context } from '../../core.ts'
import { manage, pauseUntil } from './access.ts'
import type { Environment } from './availability.ts'

export type Mapping = {
  projectId?: string | undefined
  mode?: string | undefined
  repository?: string | undefined
  directWrite?: boolean | undefined
}
export function mapping(input: Mapping, report: Environment) {
  const mode = input.mode ?? (input.repository ? 'worktree' : 'scratch')
  if ((mode === 'scratch') !== !input.repository || (mode !== 'scratch' && !input.projectId))
    fail(422, 'REPOSITORY_REQUIRED')
  if (input.repository && !report.repositories?.includes(input.repository)) fail(403, 'REPOSITORY_DENIED')
  if (mode === 'checkout' && !input.directWrite) fail(403, 'DIRECT_WRITE_REQUIRED')
  if (!report.modes.includes(mode as 'worktree' | 'checkout' | 'scratch')) fail(409, 'ENVIRONMENT_MISMATCH')
  return mode
}
export async function grantProject(c: Context, botId: string, agentId: string, input: Mapping) {
  if (!input.projectId) return
  await c.db.query(
    `insert into routing_bindings(bot_id,agent_id,runner_id,project_id,connection_id,model,mode,slots,valid_until,repository)
 select p.bot_id,p.agent_id,p.runner_id,$3,r.connection_id,r.config->>'model',r.config->>'mode',1,now()+interval '30 days',$4 from agent_placements p
 join agent_config_revisions r on r.agent_id=p.agent_id where p.bot_id=$1 and p.agent_id=$2 and p.state='active' order by r.version desc limit 1`,
    [botId, agentId, input.projectId, input.repository],
  )
  await c.event('agent.project_authorized', null, {
    botId,
    agentId,
    projectId: input.projectId,
    mode: input.mode ?? (input.repository ? 'worktree' : 'scratch'),
  })
}

// Called after an explicit detach and on subsequent reports. A paused or suspended Run still owns its slot.
export async function finishDraining(db: PoolClient, runnerId: string) {
  const ended = await db.query(
    `update agent_placements p set state='detached',is_default=false,paused_until=null
 where runner_id=$1 and state='draining' and not exists(select from routing_load(p.bot_id,p.agent_id,p.runner_id,null,null) where agent_load>0)
 returning agent_id`,
    [runnerId],
  )
  if (ended.rowCount)
    await db.query(
      `update routing_bindings set state='revoked',generation=generation+1 where agent_id=any($1) and state<>'revoked'`,
      [ended.rows.map((r) => r.agent_id)],
    )
  await db.query(
    `update runner_links l set state='detached',paused_until=null where runner_id=$1 and state='draining' and not exists(select from agent_placements p where p.runner_id=l.runner_id and p.bot_id=l.bot_id and state<>'detached')`,
    [runnerId],
  )
}

export async function updateScope(c: Context) {
  const botId = await manage(c)
  const agentId = c.params.agentId ? z.uuid().parse(c.params.agentId) : null
  const input = agentId ? agentAction.parse(c.body) : linkAction.parse(c.body)
  const action = input.action
  const target = agentId ? 'agent' : 'link'
  const runnerId: string = agentId
    ? (
        await c.db.query(
          `select runner_id from agent_placements where agent_id=$1 and bot_id=$2 and state<>'detached'`,
          [agentId, botId],
        )
      ).rows[0]?.runner_id
    : z.uuid().parse(c.params.runnerId)
  const device = (
    await c.db.query(
      `select d.owner_id=principal() owned,d.report,d.last_seen>now()-interval '2 minutes' and not d.revoked and d.valid_until>now() online,l.state
 from runner_links l join routing_devices d on d.id=l.runner_id where l.bot_id=$1 and l.runner_id=$2 and l.state<>'detached' for update of d,l`,
      [botId, runnerId],
    )
  ).rows[0]
  if (!device) fail(404, agentId ? 'AGENT_NOT_FOUND' : 'LINK_NOT_FOUND')
  if (action === 'pause' || action === 'resume') {
    const until = action === 'pause' ? pauseUntil(input.minutes) : null
    if (agentId) await c.db.query(`update agent_placements set paused_until=$2 where agent_id=$1`, [agentId, until])
    else
      await c.db.query(`update runner_links set paused_until=$3 where bot_id=$1 and runner_id=$2`, [
        botId,
        runnerId,
        until,
      ])
  } else if (action === 'default' || action === 'unset') {
    if (action === 'default')
      await c.db.query('update agent_placements set is_default=false where bot_id=$1 and is_default', [botId])
    await c.db.query('update agent_placements set is_default=$2 where agent_id=$1', [agentId, action === 'default'])
  } else if (agentId && (action === 'rename' || action === 'map')) {
    const change = agentAction.parse(input)
    const row = (
      await c.db.query(
        `select r.*,p.manual from agent_config_revisions r join agent_placements p using(workspace_id,bot_id,agent_id) where r.agent_id=$1 and p.state='active' order by version desc limit 1`,
        [agentId],
      )
    ).rows[0]
    if (!row || device.state !== 'active') fail(409, 'AGENT_UNAVAILABLE')
    if (action === 'rename') {
      if (!change.name) fail(422, 'NAME_REQUIRED')
      row.config.name = change.name
    } else {
      if (!c.admin || !device.owned || row.manual) fail(403, 'GRANT_DENIED')
      if (!device.online) fail(409, 'DEVICE_OFFLINE')
      if (!change.projectId) fail(422, 'PROJECT_REQUIRED')
      await project(c, change.projectId)
      row.config.mode = mapping(change, device.report)
      await c.db.query(
        `update routing_bindings set state='revoked',generation=generation+1 where agent_id=$1 and state<>'revoked'`,
        [agentId],
      )
    }
    await c.db.query(
      'insert into agent_config_revisions(bot_id,agent_id,version,connection_id,config) values($1,$2,$3,$4,$5)',
      [botId, agentId, row.version + 1, row.connection_id, row.config],
    )
    if (action === 'map') await grantProject(c, botId, agentId, change)
  } else {
    if (agentId && device.state === 'draining' && action === 'cancel') fail(409, 'LINK_DRAINING')
    const state = action === 'cancel' ? 'active' : action === 'stop' ? 'detached' : 'draining'
    if (!agentId) {
      await c.db.query(
        `update runner_links set state=$3,paused_until=case when $3='detached' then null else paused_until end where bot_id=$1 and runner_id=$2`,
        [botId, runnerId, state],
      )
      if (action !== 'cancel')
        await c.db.query(
          `update onboarding_requests set status='denied' where bot_id=$1 and runner_id=$2 and status in ('pending','approved')`,
          [botId, runnerId],
        )
    }
    const params = [botId, runnerId, agentId]
    const changed = await c.db.query(
      `update agent_placements set state=$4,is_default=is_default and $4<>'detached' where bot_id=$1 and runner_id=$2 and ($3::uuid is null or agent_id=$3) and state<>'detached' returning agent_id`,
      [...params, state],
    )
    if (action === 'stop')
      await c.db.query(
        `update routing_bindings set state='revoked',generation=generation+1 where agent_id=any($1) and state<>'revoked'`,
        [changed.rows.map((r) => r.agent_id)],
      )
    if (action === 'detach') await finishDraining(c.db, runnerId)
  }
  await c.event(`${target}.${action}`, null, { runnerId, botId, agentId, minutes: input.minutes })
  return { runnerId, botId, agentId, action }
}
