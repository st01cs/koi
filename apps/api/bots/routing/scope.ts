import type { PoolClient } from 'pg'
import type { z } from 'zod'
import type { onboarding, ProjectScope } from '../../../../packages/operations/onboarding.ts'
import { fail, type Context } from '../../core.ts'
import type { Environment } from './availability.ts'

type Mapping = Pick<z.infer<typeof onboarding>, 'projectScope' | 'projectId' | 'mode' | 'repository' | 'directWrite'>

export async function mapping(c: Context, input: Mapping, report: Environment) {
  const projectScope: ProjectScope =
    input.projectScope ?? (input.projectId ? { type: 'selected', projectIds: [input.projectId] } : { type: 'none' })
  if (projectScope.type === 'workspace' && projectScope.workspaceId !== c.workspace.id) fail(404, 'WORKSPACE_NOT_FOUND')
  const ids = projectScope.type === 'selected' ? projectScope.projectIds : []
  if (input.projectId && !ids.includes(input.projectId)) fail(422, 'PROJECT_MISMATCH')
  const projectId = input.projectId ?? ids[0]
  const mode = input.mode ?? (input.repository ? 'worktree' : 'scratch')
  if ((mode === 'scratch') !== !input.repository || (mode !== 'scratch' && ids.length !== 1))
    fail(422, 'REPOSITORY_REQUIRED')
  if (input.repository && !report.repositories?.includes(input.repository)) fail(403, 'REPOSITORY_DENIED')
  if (input.directWrite && mode !== 'checkout') fail(422, 'DIRECT_WRITE_UNAVAILABLE')
  if (mode === 'checkout' && !input.directWrite) fail(403, 'DIRECT_WRITE_REQUIRED')
  if (!report.modes.includes(mode)) fail(409, 'ENVIRONMENT_MISMATCH')
  if (ids.length && (await c.db.query('select from projects where id=any($1)', [ids])).rowCount !== ids.length)
    fail(404, 'PROJECT_NOT_FOUND')
  return { projectScope, projectId, mode, repository: input.repository }
}

// A device report has no principal. RLS still checks the tenant, but not these project exclusions.
const participants = '(p.bot_id,d.owner_id,p.scope_requested_by,p.scope_approved_by)'
export const projectAllowed = `not exists(select from project_roles pr where pr.project_id=j.id and pr.role='none'
  and pr.actor_id in ${participants})
  and not exists(select from members actor where actor.actor_id in ${participants}
    and (actor.status<>'active' or actor.role not in ('admin','member')
      or (actor.actor_id=p.scope_approved_by and actor.role<>'admin')))`

// A last heartbeat can predate a role change. Check the current grant at routing and dispatch too.
export const bindingAllowed = `b.scope_id is not distinct from p.scope_id
  and (p.workspace_scope_until is null or p.workspace_scope_until>clock_timestamp())
  and exists(select from projects j where j.id=b.project_id and ${projectAllowed})`

export const repositoryAllowed = `(b.repository is null or coalesce(d.report->'repositories' ? b.repository,false))`
export const dispatchAllowed = `${bindingAllowed} and ${repositoryAllowed}`

// Only explicit grants pass a selection. Reports can fill workspace grants, never selected or legacy ones.
export function materialize(
  db: PoolClient,
  runnerId: string,
  grant?: { agentId: string; ids: string[]; repository: string | undefined },
) {
  return db.query(
    `insert into routing_bindings(bot_id,agent_id,runner_id,project_id,connection_id,model,mode,slots,valid_until,repository,scope_id,scope_position)
    select p.bot_id,p.agent_id,p.runner_id,j.id,r.connection_id,r.config->>'model',r.config->>'mode',1,
      coalesce(p.workspace_scope_until,now()+interval '30 days'),$4,p.scope_id,array_position($3::uuid[],j.id)
    from agent_placements p join routing_devices d on d.id=p.runner_id
    join lateral(select connection_id,config from agent_config_revisions where agent_id=p.agent_id order by version desc limit 1) r on true
    join projects j on (j.id=any($3) or (p.workspace_scope_until>now() and r.config->>'mode'='scratch'))
    where p.runner_id=$1 and p.state='active' and not p.manual and p.scope_id is not null
      and ($2::uuid is not null or p.workspace_scope_until>now())
      and ($2::uuid is null or p.agent_id=$2) and ${projectAllowed}
      and not exists(select from routing_bindings b where b.scope_id=p.scope_id and b.project_id=j.id)
    on conflict(workspace_id,scope_id,project_id) do nothing`,
    [runnerId, grant?.agentId, grant?.ids ?? [], grant?.repository],
  )
}

export async function grantProject(
  c: Context,
  runnerId: string,
  agentId: string,
  input: Awaited<ReturnType<typeof mapping>>,
  approvedBy: string | null,
) {
  const { projectScope, projectId, mode, repository } = input
  if (projectScope.type !== 'none' && !approvedBy) fail(403, 'GRANT_DENIED')
  await c.db.query(
    `update agent_placements set scope_id=gen_random_uuid(),scope_requested_by=principal(),scope_approved_by=$2,
    workspace_scope_until=case when $3 then now()+interval '30 days' end where agent_id=$1`,
    [agentId, approvedBy, projectScope.type === 'workspace'],
  )
  if (projectScope.type === 'none') return
  const ids =
    projectScope.type === 'selected' && projectId
      ? [projectId, ...projectScope.projectIds.filter((id) => id !== projectId)]
      : []
  const bound = await materialize(c.db, runnerId, { agentId, ids, repository })
  if (ids.length && bound.rowCount !== ids.length) fail(404, 'PROJECT_NOT_FOUND')
  const botId = c.params.botId
  if (projectScope.type === 'workspace')
    await c.event('agent.project_authorized', null, { botId, agentId, mode, projectScope })
  else {
    for (const projectId of ids) await c.event('agent.project_authorized', null, { botId, agentId, projectId, mode })
  }
}
