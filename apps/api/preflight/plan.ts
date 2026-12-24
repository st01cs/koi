import { createHash } from 'node:crypto'
import type { PoolClient } from 'pg'
import { upgradePlanSchema, type UpgradePlan } from '../../../packages/contracts/index.ts'

const sources = {
  members:
    'select actor_id,name,type,role,status,capabilities,project_only,capacity from members where workspace_id=tenant()',
  roles: 'select project_id,actor_id,role from project_roles where workspace_id=tenant()',
  credentials: `select actor_id,scope,created_at,expires_at,sha256(convert_to(digest,'UTF8')) from credentials c
    where space_id=tenant() and expires_at>now() and exists(select from members where workspace_id=tenant() and actor_id=c.actor_id and type='agent')`,
  bindings:
    'select id,runner_id,agent_id,project_id,adapter,requirements,status from au_bindings where workspace_id=tenant()',
  rules: 'select id,creator_id,project_id,target_id,version,enabled from au_rules where workspace_id=tenant()',
  hooks: 'select id,project_id,creator_id,direction,events,enabled,url from au_hooks where workspace_id=tenant()',
  jobs: 'select id,agent_id,binding_id,run_id,status,until_at,revision from au_jobs where workspace_id=tenant()',
  dispatchLeases: `select id,until_at from au_jobs where workspace_id=tenant() and status in ('leased','running')`,
  activeRuns: `select id,issue_id,actor_id,status,revision,lease_until from runs where workspace_id=tenant() and status in ('running','suspended')`,
  assignments:
    'select id,assignee_id,assignment,revision from issues where workspace_id=tenant() and assignee_id is not null',
  events: 'select id,actor_id from events where workspace_id=tenant()',
}
const inventory = Object.entries(sources)
  .map(
    ([name, query]) =>
      `select '${name}' as name, count(*)::int as total, encode(sha256(convert_to(string_agg(stamp,'' order by stamp),'UTF8')),'hex') as stamp
    from (select encode(sha256(convert_to(to_jsonb(r)::text,'UTF8')),'hex') stamp from (${query}) r) s`,
  )
  .join(' union all ')

type Source = {
  actorId: string
  name: string
  system: boolean
  orphan: boolean
  privileged: boolean
  status: string | null
  profile_state: string | null
  shared: boolean | null
  maintained: boolean | null
  profile_stamp: string | null
}
export async function inspectPlan(
  db: PoolClient,
  workspaceId: string,
  facts = 'select * from upgrade_identity_facts()',
): Promise<UpgradePlan> {
  const { rows } = await db.query<Source>(`with facts as (${facts}),
    local_members as (select * from members where workspace_id=tenant()),
    system as (select system_id from spaces where id=tenant()),
    policy_actors as (
      select creator_id as actor_id from au_rules where workspace_id=tenant()
      union select target_id from au_rules where workspace_id=tenant() and target_id is not null
      union select creator_id from au_hooks where workspace_id=tenant()
      union select initiator_id from au_history where workspace_id=tenant()
    ),
    refs as (
      select actor_id from local_members where type='agent'
      union select system_id from system
      union select agent_id from au_bindings where workspace_id=tenant()
      union select agent_id from au_jobs where workspace_id=tenant()
      union select target_id from au_rules where workspace_id=tenant() and action='wake' and target_id is not null
      union select actor_id from policy_actors where actor_id not in (select actor_id from local_members)
    )
    select r.actor_id as "actorId",coalesce(m.name,'') as name,m.status,
      r.actor_id=system_id as system, m.type is distinct from 'agent' as orphan,
      m.role='admin' or exists(select from project_roles where workspace_id=tenant() and actor_id=r.actor_id and role='admin') as privileged,
      f.profile_state,f.shared,f.maintained,f.profile_stamp
    from refs r cross join system left join local_members m using(actor_id) left join facts f using(actor_id) order by r.actor_id`)
  const { rows: counts } = await db.query<{ name: string; total: number; stamp: string | null }>(
    `${inventory} order by name`,
  )
  const totals = Object.fromEntries(counts.map((row) => [row.name, row.total])) as Record<keyof typeof sources, number>
  const ordinary = rows.filter((r) => !r.system && !r.orphan)
  const identities = rows.map((r): UpgradePlan['identities'][number] => ({
    actorId: r.actorId,
    name: r.name,
    action: r.orphan ? 'review' : r.system ? 'system' : !r.profile_state ? 'review' : r.shared ? 'split' : 'preserve',
    state:
      r.profile_state === 'archived'
        ? 'archived'
        : r.status === 'active'
          ? (r.profile_state ?? (r.system ? 'active' : 'unknown'))
          : (r.status ?? 'unknown'),
  }))
  const findings: UpgradePlan['findings'] = []
  function report(
    code: UpgradePlan['findings'][number]['code'],
    count: number,
    severity: 'warning' | 'blocker' = 'warning',
  ) {
    if (count) findings.push({ code, count, severity })
  }
  const splitIdentities = ordinary.filter((r) => r.shared).length
  report('ORPHAN_REFERENCE', rows.filter((r) => r.orphan).length, 'blocker')
  report('MISSING_PROFILE', ordinary.filter((r) => !r.profile_state).length, 'blocker')
  report('MISSING_MAINTAINER', ordinary.filter((r) => r.profile_state && !r.maintained).length, 'blocker')
  report('ACTIVE_RUNS', totals.activeRuns, 'blocker')
  report('DISPATCH_LEASES', totals.dispatchLeases, 'blocker')
  report('PRIVILEGED_ROLE', ordinary.filter((r) => r.privileged).length)
  report('SYSTEM_IDENTITY', rows.filter((r) => r.system && !r.orphan).length)
  report('SPLIT_IDENTITY', splitIdentities)
  report('ROTATE_CREDENTIALS', totals.credentials)
  report('REVIEW_BINDINGS', totals.bindings)
  const version = 1
  const target = 'bot-model'
  const planId = createHash('sha256')
    .update(JSON.stringify({ version, target, workspaceId, rows, counts }))
    .digest('hex')
  return upgradePlanSchema.parse({
    version,
    target,
    workspaceId,
    planId,
    identities,
    findings,
    status: findings.some((f) => f.severity === 'blocker') ? 'blocked' : 'ready',
    totals: {
      ...totals,
      legacyAgents: ordinary.length,
      targetBots: identities.filter((i) => i.action === 'preserve' || i.action === 'split').length,
      splitIdentities,
    },
  })
}
