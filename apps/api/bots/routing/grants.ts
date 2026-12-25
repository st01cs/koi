import { z } from 'zod'
import { decision, withdrawal, type onboarding, type ProjectScope } from '../../../../packages/operations/onboarding.ts'
import { fail, type Context } from '../../core.ts'
import { human } from './access.ts'

export const requestFields = `r.id,r.bot_id as "botId",r.runner_id as "runnerId",r.profile,r.name,r.status,r.expires_at as "expiresAt",r.grants,r.required,r.scope-'fingerprint' as scope`

// Approval covers the entire selection. Never present a shortened request.
export const requestVisible = `not exists(
  select from jsonb_array_elements_text(coalesce(r.scope->'projectScope'->'projectIds',
    case when r.scope ? 'projectId' then jsonb_build_array(r.scope->'projectId') else '[]'::jsonb end)) requested(id)
  where not exists(select from projects where id=requested.id::uuid))`

type Selection = z.infer<typeof onboarding> & { projectScope: ProjectScope }
export async function authorize(
  c: Context,
  botId: string,
  input: Selection,
  name: string,
  owned: boolean,
  generation: number,
) {
  const project = input.projectScope.type !== 'none'
  const required = ['device', 'account', ...(project ? ['project'] : [])]
  const scope = {
    generation,
    fingerprint: input.fingerprint,
    background: !!input.background,
    dailyRuns: input.dailyRuns,
    projectScope: input.projectScope,
    projectId: input.projectId,
    repository: input.repository,
    mode: input.mode,
    directWrite: !!input.directWrite,
    policy: input.policy ?? 'follow',
    model: input.model,
  }
  const params = [botId, input.runnerId, input.profile, c.actor.id, scope]
  const current = (
    await c.db.query(
      `select ${requestFields},r.project_approver_id from onboarding_requests r where bot_id=$1 and runner_id=$2 and profile=$3 and actor_id=$4 and scope=$5 and status in ('pending','approved') and expires_at>clock_timestamp() order by created_at desc limit 1 for update`,
      params,
    )
  ).rows[0]
  const grants: string[] = current?.grants ?? []
  let approvedBy: string | null = current?.project_approver_id ?? null
  if (input.consent) {
    if (owned) grants.push('device', 'account')
    if (project && c.admin) {
      grants.push('project')
      approvedBy = c.actor.id
    }
  }
  const approved = required.every((key) => grants.includes(key))
  if (
    approvedBy &&
    !(
      await c.db.query(`select from members where actor_id=$1 and role='admin' and type='human' and status='active'`, [
        approvedBy,
      ])
    ).rowCount
  )
    fail(403, 'GRANT_DENIED')
  const values = [...params, name, required, [...new Set(grants)], approved ? 'used' : 'pending']
  const request = (
    await c.db.query(
      `insert into onboarding_requests as r(bot_id,runner_id,profile,actor_id,scope,name,required,grants,status,id,project_approver_id)
 values($1,$2,$3,$4,$5,$6,$7,$8,$9,coalesce($10,uuidv7()),$11) on conflict(workspace_id,id) do update set grants=excluded.grants,status=excluded.status,project_approver_id=excluded.project_approver_id returning ${requestFields}`,
      [...values, current?.id, approvedBy],
    )
  ).rows[0]
  await c.event(approved ? 'onboarding.authorized' : 'onboarding.requested', null, {
    botId,
    runnerId: input.runnerId,
    requestId: request.id,
    grants: request.grants,
  })
  return approved ? { pending: false as const, approvedBy } : { pending: true as const, request }
}

export async function decide(c: Context) {
  human(c)
  const { action, grants } = decision.parse(c.body)
  const runnerId = z.uuid().parse(c.params.id)
  const id = z.uuid().parse(c.params.requestId)
  const request = (
    await c.db.query(
      `select ${requestFields}, d.owner_id=principal() owned from onboarding_requests r join routing_devices d on d.id=r.runner_id
 where r.id=$1 and r.runner_id=$2 and r.status='pending' and ${requestVisible} and r.expires_at>now() and not d.revoked and d.generation=(r.scope->>'generation')::int for update of r`,
      [id, runnerId],
    )
  ).rows[0]
  if (!request) fail(404, 'REQUEST_NOT_FOUND')
  const allowed = (request.required as string[]).filter((key) => (key === 'project' ? c.admin : request.owned))
  const selected = grants ?? allowed
  if (!selected.length || selected.some((key) => !allowed.includes(key))) fail(403, 'GRANT_DENIED')
  const combined = [...new Set([...request.grants, ...selected])]
  const status =
    action === 'deny' ? 'denied' : request.required.every((k: string) => combined.includes(k)) ? 'approved' : 'pending'
  const result = (
    await c.db.query(
      `update onboarding_requests r set grants=$2,status=$3,project_approver_id=case when $3='denied' then null when $4 then principal() else project_approver_id end where id=$1 returning ${requestFields}`,
      [id, action === 'deny' ? [] : combined, status, selected.includes('project')],
    )
  ).rows[0]
  await c.event('onboarding.' + action, null, { requestId: id, runnerId, botId: request.botId, grants: selected })
  return result
}

// A device owner need not be a Bot maintainer. Never require access to another Bot's work to revoke a grant.
export async function withdraw(c: Context) {
  human(c)
  const runnerId = z.uuid().parse(c.params.id),
    agentId = z.uuid().parse(c.params.agentId)
  const { revoke } = withdrawal.parse(c.body)
  const row = (
    await c.db.query(
      `select p.bot_id,d.owner_id=principal() owned,a.connection_id
   from routing_devices d join agent_placements p on p.runner_id=d.id
   join lateral(select connection_id from agent_config_revisions where agent_id=p.agent_id order by version desc limit 1) a on true
   where d.id=$1 and p.agent_id=$2 and not p.manual and p.state<>'detached' and (d.owner_id=principal() or $3) for update of d,p`,
      [runnerId, agentId, c.admin],
    )
  ).rows[0]
  if (!row) fail(404, 'GRANT_NOT_FOUND')
  if (!row.owned && revoke !== 'project') fail(403, 'GRANT_DENIED')
  if (revoke === 'device')
    await c.db.query(
      `update agent_placements set state='detached',is_default=false,paused_until=null where agent_id=$1`,
      [agentId],
    )
  if (revoke === 'account')
    await c.db.query(
      `update routing_connections set state='revoked',generation=generation+1,updated_at=now() where id=$1 and state<>'revoked'`,
      [row.connection_id],
    )
  if (revoke === 'background')
    await c.db.query(`update agent_placements set background=false,daily_runs=null where agent_id=$1`, [agentId])
  if (revoke === 'project' || revoke === 'device') {
    await c.db.query(
      `update agent_placements set scope_id=gen_random_uuid(),workspace_scope_until=null,scope_requested_by=null,scope_approved_by=null where agent_id=$1`,
      [agentId],
    )
    await c.db.query(
      `update routing_bindings set state='revoked',generation=generation+1 where agent_id=$1 and state<>'revoked'`,
      [agentId],
    )
  }
  const result = { botId: row.bot_id, runnerId, agentId, revoke }
  await c.event('agent.grant_withdrawn', null, result)
  return result
}
