import { z } from 'zod'
import * as input from '../../../../packages/operations/routing.ts'
import { fail, project, type Context, type Register } from '../../core.ts'
import { manage } from './access.ts'
import { registerOnboarding } from './onboarding.ts'
import { humanAdmin, registerDevices } from './devices.ts'
import { preview } from './routes.ts'
export { dispatchAllowed } from './scope.ts'
export { device } from './devices.ts'
export { automaticRoute, reserve, revalidate } from './routes.ts'

async function saveAgent(c: Context) {
  const botId = await manage(c)
  const id = c.params.id
    ? z.uuid().parse(c.params.id)
    : (await c.db.query('insert into agent_configs(bot_id) values($1) returning agent_id', [botId])).rows[0].agent_id
  let version = 1
  let config: z.infer<typeof input.agent>
  if (c.params.id) {
    const { version: base, restoreVersion, ...patch } = input.revision.parse(c.body)
    const history = (
      await c.db.query(
        `select version,config from agent_config_revisions where bot_id=$1 and agent_id=$2 order by version desc`,
        [botId, id],
      )
    ).rows
    if (!history.length) fail(404, 'AGENT_NOT_FOUND')
    if (history[0].version !== base) fail(409, 'CONFIG_VERSION_CONFLICT')
    const source = history.find((r) => r.version === (restoreVersion ?? base))
    if (!source) fail(404, 'REVISION_NOT_FOUND')
    config = input.agent.parse({ ...source.config, ...patch })
    version = base + 1
    const placement = (
      await c.db.query(`select manual from agent_placements where agent_id=$1 and bot_id=$2 and state='active'`, [
        id,
        botId,
      ])
    ).rows[0]
    if (!placement) fail(409, 'AGENT_UNAVAILABLE')
    if (
      !placement.manual &&
      ['connectionId', 'model', 'mode', 'tools', 'slots'].some(
        (k) => JSON.stringify(config[k as keyof typeof config]) !== JSON.stringify(history[0].config[k]),
      )
    )
      fail(403, 'REAUTHORIZE_REQUIRED')
  } else {
    const { runnerId, manualProfile, ...fields } = input.manualAgent.parse(c.body)
    config = fields
    if (
      !(
        await c.db.query(
          `select from runner_links l join routing_devices d on d.id=l.runner_id where l.bot_id=$1 and l.runner_id=$2 and l.state='active' and d.owner_id=principal() and not d.revoked for update of d`,
          [botId, runnerId],
        )
      ).rowCount
    )
      fail(409, 'LINK_REQUIRED')
    await c.db.query(
      `insert into agent_placements(bot_id,runner_id,agent_id,profile,fingerprint,manual,policy) values($1,$2,$3,$4,'manual',true,'fixed')`,
      [botId, runnerId, id, manualProfile ?? config.connectionId],
    )
  }
  const conn = (
    await c.db.query('select spec,state from routing_connections where bot_id=$1 and id=$2', [
      botId,
      config.connectionId,
    ])
  ).rows[0]
  if (!conn?.spec.models.includes(config.model)) fail(422, 'MODEL_NOT_ALLOWED')
  if (config.enabled && conn.state !== 'active') fail(409, 'CONNECTION_UNAVAILABLE')
  await c.db.query(
    `insert into agent_config_revisions(bot_id,agent_id,version,connection_id,config) values($1,$2,$3,$4,$5)`,
    [botId, id, version, config.connectionId, config],
  )
  await c.event('agent.revised', null, { botId, agentId: id, version })
  return { agentId: id, version, config }
}

async function bind(c: Context) {
  humanAdmin(c)
  const botId = await manage(c)
  const { agentId, runnerId, projectId, days, slots } = input.binding.parse(c.body)
  await project(c, projectId)
  const device = (
    await c.db.query(
      `select purpose,slots from routing_devices where id=$1 and owner_id=principal() and not revoked and valid_until>now() for update`,
      [runnerId],
    )
  ).rows[0]
  if (!device || device.slots < slots) fail(409, 'DEVICE_UNAVAILABLE')
  if (
    !(
      await c.db.query(
        `select from agent_placements where agent_id=$1 and runner_id=$2 and bot_id=$3 and state='active' and manual`,
        [agentId, runnerId, botId],
      )
    ).rowCount
  )
    fail(409, 'PLACEMENT_MISMATCH')
  const current = (
    await c.db.query(
      `select r.config,c.spec from agent_config_revisions r join routing_connections c on c.id=r.connection_id and c.bot_id=r.bot_id
    where r.bot_id=$1 and agent_id=$2 order by version desc limit 1`,
      [botId, agentId],
    )
  ).rows[0]
  if (!current) fail(404, 'AGENT_NOT_FOUND')
  const { connectionId, model, mode } = current.config
  const others = (
    await c.db.query(
      `select runner_id,agent_id,bot_id,connection_id from routing_bindings where state<>'revoked' and valid_until>now() and (runner_id=$1 or connection_id=$2)`,
      [runnerId, connectionId],
    )
  ).rows
  if (device.purpose !== 'shared' && others.some((b) => b.runner_id === runnerId && b.bot_id !== botId))
    fail(409, 'DEVICE_DEDICATED')
  if (
    !current.spec.share &&
    others.some((b) => b.connection_id === connectionId && (b.agent_id !== agentId || b.runner_id !== runnerId))
  )
    fail(409, 'ACCOUNT_PRIVATE')
  const row = (
    await c.db.query(
      `insert into routing_bindings(bot_id,agent_id,runner_id,project_id,connection_id,model,mode,slots,valid_until)
    values($1,$2,$3,$4,$5,$6,$7,$8,now()+$9::int*interval '1 day') returning id,valid_until as "validUntil"`,
      [botId, agentId, runnerId, projectId, connectionId, model, mode, slots, days],
    )
  ).rows[0]
  await c.event('binding.created', null, { botId, agentId, runnerId, projectId, bindingId: row.id })
  return { ...row, agentId, runnerId, projectId }
}

export function register(add: Register) {
  registerDevices(add)
  registerOnboarding(add)
  const path = '/bots/:botId'
  add('GET', path + '/route', preview)
  add('GET', path + '/routing', async (c) => {
    const botId = await manage(c, false)
    const revisions = (
      await c.db.query(
        `select agent_id as "agentId",version,config,created_at as "createdAt" from agent_config_revisions where bot_id=$1 order by agent_id,version desc`,
        [botId],
      )
    ).rows
    const connections = (
      await c.db.query(
        `select id,spec-'secretRef' as spec,state,updated_at as "updatedAt" from routing_connections where bot_id=$1 order by id`,
        [botId],
      )
    ).rows
    const bindings = (
      await c.db.query(
        `select b.id,agent_id as "agentId",runner_id as "runnerId",project_id as "projectId",slots,state,valid_until as "validUntil" from routing_bindings b join projects p on p.id=b.project_id where bot_id=$1 order by b.id`,
        [botId],
      )
    ).rows
    const limits = (
      await c.db.query(`select daily_runs as "dailyRuns",slots from routing_budgets where bot_id=$1`, [botId])
    ).rows[0]
    return { revisions, connections, bindings, budget: limits ?? null }
  })
  add('POST', path + '/connections', async (c) => {
    humanAdmin(c)
    const botId = await manage(c)
    const spec = input.connection.parse(c.body)
    if ((spec.auth === 'apiKey') !== !!spec.secretRef) fail(422, 'SECRET_REFERENCE_REQUIRED')
    if (!spec.share && spec.slots > 1) fail(422, 'ACCOUNT_PRIVATE')
    const row = (
      await c.db.query(`insert into routing_connections(bot_id,spec) values($1,$2) returning id,state`, [botId, spec])
    ).rows[0]
    await c.event('connection.created', null, { botId, connectionId: row.id })
    return row
  })
  add('PATCH', path + '/connections/:id', async (c) => {
    humanAdmin(c)
    const botId = await manage(c)
    const { state } = input.connectionState.parse(c.body)
    const id = z.uuid().parse(c.params.id)
    if (
      !(
        await c.db.query(
          `update routing_connections set state=$3,generation=generation+(state<>$3)::int,updated_at=now() where id=$1 and bot_id=$2 and state<>'revoked'`,
          [id, botId, state],
        )
      ).rowCount
    )
      fail(404, 'CONNECTION_NOT_FOUND')
    await c.event('connection.changed', null, { botId, connectionId: id, state })
    return { id, state }
  })
  add('POST', path + '/agents', saveAgent)
  add('PATCH', path + '/agents/:id', saveAgent)
  add('PUT', path + '/budget', async (c) => {
    humanAdmin(c)
    const botId = await manage(c)
    const limits = input.budget.parse(c.body)
    await c.db.query(
      `insert into routing_budgets(bot_id,daily_runs,slots) values($1,$2,$3) on conflict(workspace_id,bot_id) do update set daily_runs=excluded.daily_runs,slots=excluded.slots`,
      [botId, limits.dailyRuns, limits.slots],
    )
    await c.event('budget.changed', null, { botId, ...limits })
    return limits
  })
  add('POST', path + '/bindings', bind)
  add('PATCH', path + '/bindings/:id', async (c) => {
    humanAdmin(c)
    const botId = await manage(c)
    const { state } = input.bindingState.parse(c.body)
    const id = z.uuid().parse(c.params.id)
    const row = (
      await c.db.query(
        `update routing_bindings set state=$3,generation=generation+(state<>$3)::int where id=$1 and bot_id=$2 and state<>'revoked' and project_id in(select id from projects) returning project_id`,
        [id, botId, state],
      )
    ).rows[0]
    if (!row) fail(404, 'BINDING_NOT_FOUND')
    await c.event('binding.changed', null, { botId, bindingId: id, projectId: row.project_id, state })
    return { id, state }
  })
}
