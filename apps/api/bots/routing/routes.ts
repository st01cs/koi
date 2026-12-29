import { z } from 'zod'
import type { Bot, Issue, Run } from '../../../../packages/contracts/index.ts'
import { type agent, type connection, preference, type report } from '../../../../packages/operations/routing.ts'
import { type Context, fail, project } from '../../core.ts'
import { bot } from '../access.ts'
import { reworkBlock } from '../activity/rework/index.ts'
import { digest } from './devices.ts'
import { bindingAllowed, repositoryAllowed } from './scope.ts'

type Choice = z.infer<typeof preference>
type Selection = 'preview' | 'automatic' | 'rework'

import { localBlock, type Placement, placementFields } from './availability.ts'

type Candidate = Placement & {
  isDefault: boolean
  policy: string
  dailyExceeded: boolean
  platformBackground: boolean
  background: boolean
  stopped: boolean
  botCapabilities: string[] | null
  agentId: string
  version: number
  config: z.infer<typeof agent>
  enabled: boolean
  spec: z.infer<typeof connection>
  connectionActive: boolean
  connectionGeneration: number
  bindingId: string | null
  runnerId: string | null
  repositoryAllowed: boolean
  reworkBlock: string | null
  bindingActive: boolean
  bindingGeneration: number
  matches: boolean
  deviceGeneration: number
  online: boolean
  trust: number
  report: Omit<z.infer<typeof report>, 'credential'> | null
  free: number
  remaining: number | null
}

// A revision fixes the requested configuration, never the current authorization.
async function candidates(
  c: Context,
  botId: string,
  projectId: string | undefined,
  target: Selection | { bindingId: string; version: number | undefined },
  reworkIssueId?: string,
) {
  const { bindingId, version } = typeof target === 'string' ? {} : target
  return (
    await c.db.query<Candidate>(
      `with configs as (
    select distinct on (agent_id) * from agent_config_revisions where bot_id=$1 and ($4::int is null or version=$4)
      order by agent_id,version desc
  ) select a.agent_id as "agentId",a.version,a.config,${placementFields},
    (select ${reworkBlock} from issues i where i.id=$6 and i.assignee_id=a.bot_id) as "reworkBlock",
    case when $5::boolean then member.capabilities end as "botCapabilities",
    $5::boolean and exists(select from delivery_stops where stopped and (scope,target_id) in
      (('workspace',tenant()),('project',$2::uuid),('bot',a.bot_id),('agent',a.agent_id),('binding',b.id),('device',p.runner_id))) as stopped,
    p.background as "platformBackground",
    p.background and coalesce(d.report->'backgroundAgents' ? p.agent_id::text,false) as background,
    coalesce(p.daily_runs<=usage.daily,false) as "dailyExceeded",
    not exists(select from agent_config_revisions later where later.agent_id=a.agent_id and later.version>=a.version and later.config->>'enabled'='false') enabled,
    m.spec-'secretRef' spec,m.state='active' as "connectionActive",m.generation as "connectionGeneration",
    b.id as "bindingId",${repositoryAllowed} as "repositoryAllowed",p.runner_id as "runnerId",b.state='active' and b.valid_until>clock_timestamp() as "bindingActive",b.generation as "bindingGeneration",
    b.connection_id=a.connection_id and b.model=a.config->>'model' and b.mode=a.config->>'mode' as matches,
    d.generation as "deviceGeneration",
    least(case when usage.busy and not p.manual then 0 end,member.capacity-u.bot_load,limits.slots-u.bot_load,(a.config->>'slots')::int-u.agent_load,
      (m.spec->>'slots')::int-u.connection_load,d.slots-u.device_load,(d.report->>'slots')::int-u.device_load,b.slots-u.binding_load) as free,
    limits.daily_runs-u.daily as remaining
    from configs a join routing_connections m on m.id=a.connection_id and m.bot_id=a.bot_id
    join agent_placements p on p.agent_id=a.agent_id and p.bot_id=a.bot_id and p.state<>'detached'
    join runner_links l on l.bot_id=p.bot_id and l.runner_id=p.runner_id
    join members member on member.actor_id=a.bot_id
    left join routing_budgets limits on limits.bot_id=a.bot_id
    join routing_devices d on d.id=p.runner_id
    left join routing_bindings b on b.runner_id=p.runner_id and b.bot_id=a.bot_id and b.agent_id=a.agent_id and ${bindingAllowed}
      and ($2::uuid is null or b.project_id=$2)
    cross join lateral profile_load(p.runner_id,p.fingerprint) usage
    cross join lateral routing_load(a.bot_id,a.agent_id,b.runner_id,b.id,a.connection_id) u
    where ($3::uuid is null or b.id=$3) and (not $5 or not p.manual)`,
      [botId, projectId, bindingId, version, target === 'automatic' || target === 'rework', reworkIssueId],
    )
  ).rows
}

function backgroundBlock(r: Candidate) {
  if (r.manual) return 'BACKGROUND_DENIED'
  if (!r.platformBackground) return 'BACKGROUND_PLATFORM_DISABLED'
  if (!r.background)
    return r.report?.backgroundBlocks?.find((block) => block.agentId === r.agentId)?.reason ?? 'BACKGROUND_DENIED'
  if (r.dailyExceeded) return 'BUDGET_EXHAUSTED'
  return null
}

function exclude(r: Candidate, issue?: Issue, existing = false) {
  if (r.stopped) return 'EXECUTION_STOPPED'
  if (!r.enabled) return 'AGENT_DISABLED'
  if (!r.connectionActive) return 'CONNECTION_UNAVAILABLE'
  if (!r.bindingId) return 'NO_BINDING'
  if (!r.bindingActive || !r.matches) return 'BINDING_UNAVAILABLE'
  const block = localBlock(r, existing)
  if (block) return block
  if (!r.report?.approved.includes(r.bindingId)) return 'DEVICE_REFUSED'
  if (!r.repositoryAllowed) return 'REPOSITORY_DENIED'
  if (
    !r.report.engines.includes(r.spec.engine) ||
    !r.report.modes.includes(r.config.mode) ||
    r.config.tools.some((t) => !r.report!.tools.includes(t))
  )
    return 'ENVIRONMENT_MISMATCH'
  const required = issue?.fields.requiredCapabilities ?? []
  if (
    !Array.isArray(required) ||
    required.some((cap) => !r.config.capabilities.includes(cap) || r.botCapabilities?.includes(cap) === false)
  )
    return 'CAPABILITY_REQUIRED'
  if (!existing) {
    if (r.remaining !== null && r.remaining <= 0) return 'BUDGET_EXHAUSTED'
    if (r.free <= 0) return 'AT_CAPACITY'
  }
  return null
}

function selectedModel(r: Candidate) {
  return r.policy === 'fixed'
    ? r.config.model
    : (r.report?.profiles?.find((p) => p.key === r.profile)?.model ?? 'local')
}
function rank(r: Candidate, choice: Choice, active: boolean, issue?: Issue) {
  const match =
    (!choice.agentId || choice.agentId === r.agentId) &&
    (!choice.runnerId || choice.runnerId === r.runnerId) &&
    (!choice.engine || choice.engine === r.spec.engine) &&
    (!choice.model || choice.model === selectedModel(r))
  const reason = !active
    ? 'BOT_UNAVAILABLE'
    : choice.mode === 'Required' && !match
      ? 'REQUIRED_MISMATCH'
      : exclude(r, issue)
  return {
    agentId: r.agentId,
    bindingId: r.bindingId,
    runnerId: r.runnerId,
    configVersion: r.version,
    name: r.config.name,
    engine: r.spec.engine,
    model: selectedModel(r),
    reason,
    preferred:
      choice.mode === 'Preferred' &&
      match &&
      (!!choice.agentId || !!choice.runnerId || !!choice.engine || !!choice.model || r.isDefault),
    isDefault: r.isDefault,
    priority: r.config.priority,
    free: r.free,
    rule:
      !!issue && (r.config.issueTypes.includes(issue.type) || r.config.labels.some((l) => issue.labels.includes(l))),
  }
}
async function ranked(c: Context, b: Bot, choice: Choice, issue: Issue | undefined, selection: Selection) {
  const rows = await candidates(
    c,
    b.id,
    issue?.projectId ?? choice.projectId,
    selection,
    selection === 'rework' ? issue?.id : undefined,
  )
  const items = rows
    .map((r) => {
      const item = rank(r, choice, b.state === 'active', issue)
      if (selection === 'preview' || item.reason) return item
      const missingContext = selection === 'rework' && r.report?.supportsRework !== true
      return { ...item, reason: backgroundBlock(r) ?? r.reworkBlock ?? (missingContext ? 'REWORK_UNSUPPORTED' : null) }
    })
    .sort(
      (a, b) =>
        Number(b.preferred) - Number(a.preferred) ||
        Number(b.rule) - Number(a.rule) ||
        b.priority - a.priority ||
        b.free - a.free ||
        Number(b.isDefault) - Number(a.isDefault) ||
        a.agentId.localeCompare(b.agentId) ||
        String(a.bindingId).localeCompare(String(b.bindingId)),
    )
  return { items, selected: items.find((i) => !i.reason) ?? null }
}
export async function preview(c: Context) {
  const b = await bot(c, c.params.botId!, c.actor.type === 'bot' ? 'self' : 'manage')
  const choice = preference.parse(c.query)
  const issue = choice.ref ? await c.issue(choice.ref) : undefined
  if (choice.projectId) await project(c, choice.projectId)
  if (issue && choice.projectId && issue.projectId !== choice.projectId) fail(422, 'PROJECT_MISMATCH')
  return ranked(c, b, choice, issue, 'preview')
}

export async function automaticRoute(
  c: Context,
  issue: Issue,
  selection: 'automatic' | 'rework' = 'automatic',
): Promise<{ bindingId: string; reason: null } | { bindingId: null; reason: string }> {
  if (issue.assigneeId !== c.actor.id) return { bindingId: null, reason: 'NOT_ASSIGNEE' }
  if (c.actor.type !== 'bot') return { bindingId: null, reason: 'BOT_UNAVAILABLE' }
  const b = await bot(c, c.actor.id)
  const { items, selected } = await ranked(c, b, { mode: 'Auto' }, issue, selection)
  return selected?.bindingId
    ? { bindingId: selected.bindingId, reason: null }
    : { bindingId: null, reason: items[0]?.reason ?? 'NO_CONFIGURATION' }
}

async function lock(c: Context) {
  await c.db.query('select from bots where actor_id=$1 for update', [c.actor.id])
  await bot(c, c.actor.id, 'self')
}
async function authorized(c: Context, issue: Issue, agentId: string, bindingId: string, version?: number) {
  const credential = c.body.credential
  if (
    typeof credential !== 'string' ||
    credential.length > 128 ||
    !(
      await c.db.query(
        `select from routing_devices d join routing_bindings b on b.runner_id=d.id
    where b.id=$1 and b.agent_id=$2 and b.bot_id=$3 and b.project_id=$4 and d.credential_digest=$5 and d.valid_until>clock_timestamp() and not d.revoked for update of d`,
        [bindingId, agentId, c.actor.id, issue.projectId, digest(credential)],
      )
    ).rowCount
  )
    fail(403, 'DEVICE_DENIED')
  const [route] = await candidates(
    c,
    c.actor.id,
    issue.projectId,
    { bindingId, version },
    version === undefined ? issue.id : undefined,
  )
  if (!route) fail(403, 'BINDING_UNAVAILABLE')
  const reason = exclude(route, issue, version !== undefined)
  if (reason) fail(409, reason)
  return route
}

export async function reserve(c: Context, issue: Issue): Promise<Record<string, unknown>> {
  await lock(c)
  if (!(await c.db.query('select from agent_config_revisions where bot_id=$1 limit 1', [c.actor.id])).rowCount)
    fail(409, 'NO_CONFIGURATION')
  const { agentId, bindingId } = z.object({ agentId: z.uuid(), bindingId: z.uuid() }).parse(c.body)
  const r = await authorized(c, issue, agentId, bindingId)
  // authorized holds the device lock. A heartbeat may have removed support since queue selection.
  if (r.reworkBlock) fail(409, r.reworkBlock)
  const background = c.automaticDispatch || (!c.manualDispatch && !r.manual)
  if (background) {
    const reason = backgroundBlock(r)
    if (reason === 'BACKGROUND_PLATFORM_DISABLED') fail(403, 'BACKGROUND_DENIED')
    if (reason) fail(reason === 'BACKGROUND_DENIED' ? 403 : 409, reason)
  }
  return {
    background,
    agentId: r.agentId,
    configVersion: r.version,
    bindingId: r.bindingId,
    runnerId: r.runnerId,
    connectionId: r.config.connectionId,
    bindingGeneration: r.bindingGeneration,
    deviceGeneration: r.deviceGeneration,
    connectionGeneration: r.connectionGeneration,
    model: selectedModel(r),
    tools: r.config.tools,
    engine: r.spec.engine,
    provider: r.spec.provider,
    connectionAuth: r.spec.auth,
    customEndpoint: !!r.spec.endpoint,
    mode: r.config.mode,
    timeoutMinutes: r.config.timeoutMinutes,
    routeVersion: 1,
    routedAt: new Date().toISOString(),
  }
}

export async function revalidate(c: Context, run: Run): Promise<void> {
  if (run.actorId !== c.actor.id) fail(403, 'NOT_EXECUTOR')
  await lock(c)
  const snapshot = z
    .object({ agentId: z.uuid(), bindingId: z.uuid(), configVersion: z.int().positive() })
    .safeParse(run.data)
  if (!snapshot.success) fail(409, 'NO_CONFIGURATION')
  const { agentId, bindingId, configVersion } = snapshot.data
  const r = await authorized(c, await c.issue(run.issueId), agentId, bindingId, configVersion)
  if (
    r.bindingGeneration !== run.data?.bindingGeneration ||
    r.deviceGeneration !== run.data.deviceGeneration ||
    r.connectionGeneration !== run.data.connectionGeneration
  )
    fail(403, 'ROUTE_REVOKED')
  if (run.data?.background && (r.manual || !r.background)) fail(403, 'BACKGROUND_DENIED')
  if (Date.now() >= Date.parse(run.createdAt) + r.config.timeoutMinutes * 60000) fail(409, 'RUN_TIMEOUT')
}
