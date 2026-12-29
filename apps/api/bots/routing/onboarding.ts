import { runnerLink, onboarding, draft } from '../../../../packages/operations/onboarding.ts'
import { agent } from '../../../../packages/operations/routing.ts'
import { fail, type Register, type Context } from '../../core.ts'
import { enableAssignmentExecution } from '../activity/index.ts'
import { humanAdmin } from './devices.ts'
import { manage } from './access.ts'
import { authorize, decide, requestFields, requestVisible, withdraw } from './grants.ts'
import { devices, inventory, overview } from './inventory.ts'
import { updateScope } from './lifecycle.ts'
import { grantProject, mapping } from './scope.ts'
import type { Environment } from './availability.ts'

const linkFields = `runner_id as "runnerId",state,paused_until as "pausedUntil",coalesce(paused_until>now(),false) paused`
async function link(c: Context) {
  const botId = await manage(c)
  const { runnerId } = runnerLink.parse(c.body)
  const device = (
    await c.db.query(
      `select purpose from routing_devices where id=$1 and not revoked and (owner_id=principal() or purpose='shared') for update`,
      [runnerId],
    )
  ).rows[0]
  if (!device) fail(404, 'DEVICE_NOT_FOUND')
  if (
    device.purpose !== 'shared' &&
    (
      await c.db.query(`select from runner_links where runner_id=$1 and bot_id<>$2 and state<>'detached'`, [
        runnerId,
        botId,
      ])
    ).rowCount
  )
    fail(409, 'DEVICE_DEDICATED')
  const result = (
    await c.db.query(
      `insert into runner_links(bot_id,runner_id) values($1,$2) on conflict(workspace_id,bot_id,runner_id) do update set state=case when runner_links.state='detached' then 'active' else runner_links.state end returning ${linkFields}`,
      [botId, runnerId],
    )
  ).rows[0]
  await c.event('runner.linked', null, { botId, runnerId })
  return result
}
async function attach(c: Context) {
  const botId = await manage(c)
  const input = onboarding.parse(c.body)
  const { runnerId, profile: key, fingerprint, autoExecute } = input
  if (autoExecute) humanAdmin(c)
  const device = (
    await c.db.query(
      `select d.report,d.name,d.generation, d.owner_id=principal() owned,
 d.last_seen>now()-interval '2 minutes' and d.valid_until>now() and not d.revoked online
 from routing_devices d join runner_links l on l.runner_id=d.id where d.id=$1 and l.bot_id=$2 and l.state='active' for update of d,l`,
      [runnerId, botId],
    )
  ).rows[0]
  if (!device) fail(409, 'LINK_REQUIRED')
  if (!device.online || !device.report) fail(409, 'DEVICE_OFFLINE')
  const report: Environment = device.report
  const profile = report.profiles?.find((x) => x.key === key)
  if (!profile || profile.fingerprint !== fingerprint) fail(409, 'PROFILE_CHANGED')
  if (profile.status !== 'ready') fail(409, 'ACCOUNT_UNAVAILABLE')
  const existing = (
    await c.db.query(
      `select agent_id as "agentId",fingerprint from agent_placements where bot_id=$1 and runner_id=$2 and profile=$3 and state<>'detached'`,
      [botId, runnerId, key],
    )
  ).rows[0]
  if (existing) {
    if (existing.fingerprint !== fingerprint) fail(409, 'PROFILE_CHANGED')
    return { agentId: existing.agentId, created: false }
  }
  const policy = input.policy ?? 'follow'
  if (policy === 'fixed' && !input.model) fail(422, 'MODEL_REQUIRED')
  const model = policy === 'fixed' ? input.model! : (profile.model ?? 'local')
  const grant = await mapping(c, input, report)
  if (input.background && grant.projectScope.type === 'none') fail(422, 'PROJECT_REQUIRED')
  if (
    autoExecute &&
    (!input.consent ||
      !input.background ||
      grant.projectScope.type !== 'selected' ||
      grant.projectScope.projectIds.length !== 1 ||
      grant.projectId !== autoExecute.projectId)
  )
    fail(422, 'PROJECT_MISMATCH')
  const name = input.name ?? `${profile.name} · ${device.name}`.slice(0, 100)
  const authorization = await authorize(c, botId, { ...input, ...grant }, name, device.owned, device.generation)
  if (authorization.pending) return authorization
  const spec = {
    provider: profile.engine,
    engine: profile.engine,
    auth: profile.auth,
    models: [model],
    slots: 1,
    share: false,
  }
  const connectionId = (
    await c.db.query('insert into routing_connections(bot_id,spec) values($1,$2) returning id', [botId, spec])
  ).rows[0].id
  const config = agent.parse({ name, connectionId, model, mode: grant.mode })
  const agentId = (await c.db.query('insert into agent_configs(bot_id) values($1) returning agent_id', [botId])).rows[0]
    .agent_id
  const makeDefault =
    input.makeDefault ??
    !(await c.db.query(`select from agent_placements where bot_id=$1 and state<>'detached'`, [botId])).rowCount
  if (makeDefault)
    await c.db.query('update agent_placements set is_default=false where bot_id=$1 and is_default', [botId])
  await c.db.query(
    `insert into agent_placements(bot_id,agent_id,runner_id,profile,fingerprint,policy,is_default,background,daily_runs) values($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      botId,
      agentId,
      runnerId,
      key,
      fingerprint,
      policy,
      makeDefault,
      input.background ?? false,
      input.background ? (input.dailyRuns ?? 20) : null,
    ],
  )
  await c.db.query(
    'insert into agent_config_revisions(bot_id,agent_id,version,connection_id,config) values($1,$2,1,$3,$4)',
    [botId, agentId, connectionId, config],
  )
  await grantProject(c, runnerId, agentId, grant, authorization.approvedBy)
  if (autoExecute) await enableAssignmentExecution(c, autoExecute)
  await c.db.query('delete from onboarding_drafts where bot_id=$1 and actor_id=principal()', [botId])
  await c.event('agent.attached', null, { botId, runnerId, agentId, policy, makeDefault })
  return { agentId, created: true }
}
async function saveDraft(c: Context) {
  const botId = await manage(c)
  const data = draft.parse(c.body)
  if (data.clear) {
    await c.db.query('delete from onboarding_drafts where bot_id=$1 and actor_id=principal()', [botId])
    return { draft: null }
  }
  if (
    data.runnerId &&
    !(
      await c.db.query("select from routing_devices where id=$1 and (owner_id=principal() or purpose='shared')", [
        data.runnerId,
      ])
    ).rowCount
  )
    fail(404, 'DEVICE_NOT_FOUND')
  return (
    await c.db.query(
      `insert into onboarding_drafts(bot_id,draft) values($1,$2) on conflict(workspace_id,bot_id,actor_id) do update set draft=excluded.draft,expires_at=excluded.expires_at returning draft,expires_at as "expiresAt"`,
      [botId, data],
    )
  ).rows[0]
}
export function registerOnboarding(add: Register) {
  const root = '/bots/:botId/onboarding'
  add('GET', root, async (c) => {
    const botId = await manage(c, false)
    const links = (
      await c.db.query(`select ${linkFields} from runner_links where bot_id=$1 and state<>'detached'`, [botId])
    ).rows
    const current = (
      await c.db.query(
        'select draft from onboarding_drafts where bot_id=$1 and actor_id=principal() and expires_at>now()',
        [botId],
      )
    ).rows[0]
    const requests = (
      await c.db.query(
        `select ${requestFields} from onboarding_requests r where bot_id=$1 and actor_id=principal() and status<>'used' and expires_at>now() and ${requestVisible} order by created_at desc`,
        [botId],
      )
    ).rows
    return {
      devices: await devices(c, botId),
      links,
      agents: (await inventory(c.db, { botId })).map(overview),
      draft: current?.draft ?? null,
      requests,
    }
  })
  add('POST', '/bots/:botId/runners', link)
  add('PATCH', '/bots/:botId/runners/:runnerId', updateScope)
  add('PUT', root + '/draft', saveDraft)
  add('POST', root, attach)
  add('PATCH', root + '/:agentId', updateScope)
  add('PATCH', '/devices/:id/agents/:agentId/grants', withdraw)
  add('PATCH', '/devices/:id/requests/:requestId', decide)
}
