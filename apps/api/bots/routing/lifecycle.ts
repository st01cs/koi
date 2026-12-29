import { z } from 'zod'
import type { PoolClient } from 'pg'
import { agentAction, enableBackground, linkAction } from '../../../../packages/operations/onboarding.ts'
import { fail, type Context } from '../../core.ts'
import { manage, pauseUntil } from './access.ts'
import { inventory } from './inventory.ts'
import { grantProject, mapping } from './scope.ts'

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
  const input = agentId ? agentAction.or(enableBackground).parse(c.body) : linkAction.parse(c.body)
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
  if (input.action === 'enableBackground') {
    if (!agentId || !c.admin || !device.owned) fail(403, 'GRANT_DENIED')
    if (!device.online) fail(409, 'DEVICE_OFFLINE')
    const entry = (await inventory(c.db, { botId, runnerId })).find((a) => a.agentId === agentId)
    if (
      !entry ||
      entry.manual ||
      entry.state !== 'active' ||
      device.state !== 'active' ||
      !entry.connected ||
      !entry.enabled ||
      entry.activeRuns ||
      entry.background ||
      entry.version !== input.version
    )
      fail(409, 'AGENT_UNAVAILABLE')
    if (!entry.bindings.length) fail(422, 'PROJECT_REQUIRED')
    const profile = entry.report?.profiles?.find((p) => p.key === entry.profile)
    if (!profile || profile.fingerprint !== entry.fingerprint || profile.status !== 'ready')
      fail(409, 'PROFILE_CHANGED')
    await c.db.query(`update agent_placements set background=true,daily_runs=$2 where agent_id=$1`, [
      agentId,
      input.dailyRuns,
    ])
    // A previous grant's heartbeat cannot authorize the new background request.
    await c.db.query(
      `update routing_devices set report=jsonb_set(report,'{backgroundAgents}',(report->'backgroundAgents') - $2::text) where id=$1 and report->'backgroundAgents' ? $2::text`,
      [runnerId, agentId],
    )
    await c.db.query(
      `insert into agent_config_revisions(bot_id,agent_id,version,connection_id,config) select bot_id,agent_id,version+1,connection_id,config from agent_config_revisions where bot_id=$1 and agent_id=$2 and version=$3`,
      [botId, agentId, input.version],
    )
    const result = { runnerId, botId, agentId, action, dailyRuns: input.dailyRuns }
    await c.event('agent.background_enabled', null, result)
    return result
  }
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
    let grant: Awaited<ReturnType<typeof mapping>> | undefined
    if (action === 'rename') {
      if (!change.name) fail(422, 'NAME_REQUIRED')
      row.config.name = change.name
    } else {
      if (!c.admin || !device.owned || row.manual) fail(403, 'GRANT_DENIED')
      if (!device.online) fail(409, 'DEVICE_OFFLINE')
      if (!change.projectId && !change.projectScope) fail(422, 'PROJECT_REQUIRED')
      grant = await mapping(c, change, device.report)
      row.config.mode = grant.mode
      await c.db.query(
        `update routing_bindings set state='revoked',generation=generation+1 where agent_id=$1 and state<>'revoked'`,
        [agentId],
      )
    }
    await c.db.query(
      'insert into agent_config_revisions(bot_id,agent_id,version,connection_id,config) values($1,$2,$3,$4,$5)',
      [botId, agentId, row.version + 1, row.connection_id, row.config],
    )
    if (grant) await grantProject(c, runnerId, agentId, grant, c.actor.id)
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
