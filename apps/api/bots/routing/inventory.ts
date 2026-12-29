import type { PoolClient } from 'pg'
import { runnerPaths } from '../../../../packages/operations/home.ts'
import type { ProjectScope } from '../../../../packages/operations/onboarding.ts'
import { backgroundBlock } from '../../../../packages/operations/routing.ts'
import type { Context } from '../../core.ts'
import { localBlock, type Placement, placementFields } from './availability.ts'
import { requestFields, requestVisible } from './grants.ts'
import { materialize, projectAllowed } from './scope.ts'

export async function devices(c: Context, botId?: string) {
  const { rows } = await c.db.query(
    `select d.id,d.name,d.purpose,d.owner_id as "ownerId", d.owner_id=principal() owned,d.trust,d.slots,d.revoked,d.valid_until as "validUntil",d.last_seen as "lastSeen",
 coalesce(d.valid_until>now() and not d.revoked,false) paired,
 coalesce(d.valid_until>now() and not d.revoked and d.last_seen>now()-interval '2 minutes',false) online,
 coalesce(d.paused_until>now(),false) paused,d.paused_until as "pausedUntil",d.scan_requested_at is not null as "scanRequested",
 case when d.last_seen>now()-interval '7 days' then d.report-'approved'-'approvedAgents'-'backgroundAgents'-'backgroundBlocks'-'homeSync' end as report,
 coalesce((select jsonb_agg(jsonb_build_object('id',l.bot_id,'name',m.name)) from runner_links l join members m on m.actor_id=l.bot_id where l.runner_id=d.id and l.state<>'detached' and (d.owner_id=principal() or $1 or l.bot_id=$2)), '[]') as bots,
 case when d.owner_id=principal() or $1 then (select device_load from routing_load(null,null,d.id,null,null)) else 0 end as "activeRuns"
 from routing_devices d where d.owner_id=principal() or $1 or (d.purpose='shared' and not d.revoked) order by d.id`,
    [c.admin, botId],
  )
  const requests = (
    await c.db.query(
      `select ${requestFields} from onboarding_requests r join routing_devices d on d.id=r.runner_id where ${requestVisible} and r.status in ('pending','approved') and r.expires_at>now() and not d.revoked and (d.owner_id=principal() or r.actor_id=principal() or ($1 and 'project'=any(r.required))) order by r.created_at desc`,
      [c.admin],
    )
  ).rows
  const grants = botId
    ? []
    : (
        await c.db.query(`select p.runner_id as "runnerId",p.bot_id as "botId",p.agent_id as "agentId",p.profile,
      a.config->>'name' as name, m.state='active' as account,p.background,
      coalesce(p.workspace_scope_until>now(),exists(
        select from routing_bindings b join projects j on j.id=b.project_id
        where b.agent_id=p.agent_id and b.state<>'revoked' and b.valid_until>now() and ${projectAllowed}
      )) as project
    from agent_placements p join routing_devices d on d.id=p.runner_id
    join lateral(select connection_id,config from agent_config_revisions where agent_id=p.agent_id order by version desc limit 1) a on true
    join routing_connections m on m.id=a.connection_id
    where p.state<>'detached' and not p.manual and not d.revoked and d.owner_id=principal() order by p.created_at,p.agent_id`)
      ).rows
  return rows.map((row) => {
    if (!row.owned && row.purpose !== 'shared') row.report = null
    if (!row.owned && row.report && !botId && !c.admin) {
      delete row.report.profiles
      delete row.report.repositories
      delete row.report.tools
    }
    return {
      ...row,
      ...(!botId && row.owned && { grants: grants.filter((g) => g.runnerId === row.id) }),
      requests: requests.filter((r) => r.runnerId === row.id),
    }
  })
}

type Entry = Placement & {
  runnerId: string
  botId: string
  engine: string
  model: string
  name: string
  state: string
  personalCreated?: Date | null
  version: number
  policy: string
  isDefault: boolean
  botName: string
  scopeId: string | null
  workspaceScope: string | null
  bindings: { bindingId: string; projectId: string; projectKey: string }[]
  repository: string | null
  mode: 'scratch' | 'worktree' | 'checkout'
  enabled: boolean
  connected: boolean
  active: boolean
  background: boolean
  dailyRuns: number | null
  dailyExceeded: boolean
  activeRuns: number
  pausedUntil: Date | null
  ownPause: boolean
}
export async function inventory(db: PoolClient, filter: { botId?: string; runnerId?: string }) {
  const { rows } = await db.query<Entry>(
    `select ${placementFields},p.agent_id as "agentId",p.bot_id as "botId",p.runner_id as "runnerId",p.state,p.background,p.daily_runs as "dailyRuns",p.paused_until as "pausedUntil",coalesce(p.paused_until>now(),false) as "ownPause",
 coalesce(p.background and p.daily_runs<=(select daily from profile_load(p.runner_id,p.fingerprint)),false) as "dailyExceeded",
 case when d.purpose='personal' and r.version=1 and r.author_id=d.owner_id then r.created_at end as "personalCreated",
 r.version,r.config->>'name' as name, (r.config->>'enabled')::boolean enabled, m.state='active' connected, b.state='active' active, m.spec->>'engine' engine,
 case when p.policy='fixed' then r.config->>'model' else coalesce(local.item->>'model','local') end model,
 bm.name as "botName", p.scope_id as "scopeId", case when p.workspace_scope_until>now() then p.workspace_id end as "workspaceScope",
 coalesce(rb.bindings,'[]') bindings,rb.repository,r.config->>'mode' as mode,
 (select agent_load from routing_load(p.bot_id,p.agent_id,p.runner_id,null,r.connection_id)) as "activeRuns"
 from agent_placements p join runner_links l using(workspace_id,bot_id,runner_id) join routing_devices d on d.id=p.runner_id
 join bots b on b.actor_id=p.bot_id join members bm on bm.actor_id=p.bot_id
 join lateral(select * from agent_config_revisions where agent_id=p.agent_id order by version desc limit 1) r on true
 join routing_connections m on m.id=r.connection_id and m.bot_id=p.bot_id
 left join lateral(select item from jsonb_array_elements(d.report->'profiles') item where item->>'key'=p.profile limit 1) as local on true
 left join lateral(
   select jsonb_agg(jsonb_build_object('bindingId',x.id,'projectId',j.id,'projectKey',j.key) order by x.scope_position,case when p.scope_id is not null then x.id end,x.id desc) bindings,
     max(x.repository) repository
   from routing_bindings x join projects j on j.id=x.project_id
   where x.agent_id=p.agent_id and x.scope_id is not distinct from p.scope_id and x.state='active' and x.valid_until>now()
     and (p.workspace_scope_until is null or p.workspace_scope_until>now()) and ${projectAllowed}
 ) rb on true
 where p.state<>'detached' and ($1::uuid is null or p.bot_id=$1) and ($2::uuid is null or p.runner_id=$2) order by p.created_at,p.agent_id`,
    [filter.botId, filter.runnerId],
  )
  return rows
}
function projectScope(r: Entry): ProjectScope {
  if (r.workspaceScope) return { type: 'workspace', workspaceId: r.workspaceScope }
  if (r.bindings.length) return { type: 'selected', projectIds: r.bindings.map((b) => b.projectId) }
  return { type: 'none' }
}
export function reason(r: Entry, existing = false) {
  if (!r.active) return 'BOT_UNAVAILABLE'
  if (!r.enabled) return 'AGENT_DISABLED'
  if (!r.connected) return 'CONNECTION_UNAVAILABLE'
  return localBlock(r, existing)
}
export function overview(r: Entry) {
  const block = reason(r)
  const ready = !block
  const backgroundApproved = r.report?.backgroundAgents?.includes(r.agentId) === true
  const backgroundReason =
    r.online && !r.manual && r.background && !backgroundApproved
      ? backgroundBlock.shape.reason.safeParse(r.report?.backgroundBlocks?.find((b) => b.agentId === r.agentId)?.reason)
          .data
      : null
  const approved = new Set(r.report?.approved)
  const bindings = r.bindings.map((b) => ({ ...b, approved: approved.has(b.bindingId) }))
  const work =
    ready &&
    (!r.repository || !!r.report?.repositories?.includes(r.repository)) &&
    bindings.some((b) => b.approved) &&
    !!r.report?.modes.includes(r.mode)
  return {
    agentId: r.agentId,
    manual: r.manual,
    homeSync: r.manual ? undefined : (r.report?.homeSync?.find((h) => h.agentId === r.agentId)?.state ?? 'pending'),
    runnerId: r.runnerId,
    profile: r.profile,
    name: r.name,
    engine: r.engine,
    model: r.model,
    policy: r.policy,
    isDefault: r.isDefault,
    state: r.state,
    paused: r.ownPause,
    pausedUntil: r.pausedUntil,
    version: r.version,
    activeRuns: r.activeRuns,
    ready,
    reason: block,
    mode: r.mode,
    repository: r.repository,
    projectId: r.bindings[0]?.projectId ?? null,
    projectScope: projectScope(r),
    bindings,
    background: r.background,
    dailyRuns: r.dailyRuns,
    dailyExceeded: r.dailyExceeded,
    backgroundReason: backgroundReason ?? null,
    capabilities: {
      chat: ready && !r.manual && !!r.report?.isolated && r.report.modes.includes('scratch'),
      work,
      code: work && !!r.repository,
      test: work && !!r.report?.tools.includes('test'),
      push: false,
      autonomous: work && r.background && !r.dailyExceeded && (r.manual || backgroundApproved),
    },
  }
}
export async function assignments(db: PoolClient, runnerId: string) {
  await materialize(db, runnerId)
  const rows = await inventory(db, { runnerId })
  const homes = []
  // Only release approved, published directives. Memory content travels separately per authorized issue.
  const allowed = rows.filter(
    (r) =>
      !r.manual && r.report?.isolated && !reason({ ...r, report: { ...r.report, homeSync: [] } }) && r.report.homeSync,
  )
  if (allowed.length) {
    const { rows: files } = await db.query<{ bot_id: string; path: string; version: number; content: string | null }>(
      `select distinct on (bot_id,path) bot_id,path,version,content from bot_home_versions
       where bot_id=any($1) and path=any($2) order by bot_id,path,version desc`,
      [allowed.map((r) => r.botId), [...new Set(allowed.flatMap((r) => runnerPaths(r.agentId, r.engine)))]],
    )
    for (const a of allowed) {
      const paths = runnerPaths(a.agentId, a.engine)
      const entries = files.filter((f) => f.bot_id === a.botId && paths.includes(f.path))
      // Versions are append-only. Include tombstones so deletion invalidates cached files too.
      const revision = entries.reduce((sum, f) => sum + f.version, 0)
      if (a.report?.homeSync?.some((h) => h.agentId === a.agentId && h.revision === revision && h.state === 'synced'))
        continue
      homes.push({
        agentId: a.agentId,
        botId: a.botId,
        revision,
        directives: entries.flatMap(({ path, content, version }) =>
          content === null ? [] : [{ path: path.startsWith('agents/') ? 'INSTRUCTIONS.md' : path, version, content }],
        ),
      })
    }
  }
  const assignments = rows
    .filter(
      (r) =>
        !r.manual &&
        !r.detached &&
        r.enabled &&
        r.connected &&
        r.active &&
        r.report?.profiles?.some((p) => p.key === r.profile && p.fingerprint === r.fingerprint && p.status === 'ready'),
    )
    .map((r) => ({
      agentId: r.agentId,
      botId: r.botId,
      name: r.name,
      profile: r.profile,
      fingerprint: r.fingerprint,
      model: r.model,
      engine: r.engine,
      mode: r.mode,
      botName: r.botName,
      background: r.background,
      dailyRuns: r.dailyRuns,
      scopeId: r.scopeId,
      projectScope: projectScope(r),
      bindings: r.bindings,
      bindingId: r.bindings[0]?.bindingId ?? null,
      projectId: r.bindings[0]?.projectId,
      repository: r.repository ?? undefined,
    }))
  const personalAgents = Object.fromEntries(
    rows.flatMap((r) => (r.personalCreated ? [[r.agentId, r.personalCreated.toISOString()]] : [])),
  )
  return { assignments, homes, personalAgents }
}
export async function eligibleChat(db: PoolClient, runnerId: string, existing = false) {
  return (await inventory(db, { runnerId }))
    .filter((r) => !r.manual && !reason(r, existing) && r.report?.isolated && r.report.modes.includes('scratch'))
    .map(({ botId, agentId, profile, fingerprint, engine, model, isDefault }) => ({
      botId,
      agentId,
      profile,
      fingerprint,
      engine,
      model,
      isDefault,
    }))
}
