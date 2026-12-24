import { type Context, fail, type Register } from '../../apps/api/core.ts'
import { automationAction, automationPermissions, type AutomationSettings } from '../../packages/contracts/index.ts'
import { id, parse, project } from './shared.ts'

// A control change and a rule attempt must agree on which one committed first.
export async function lockRules(c: Context) {
  if (c.workspace.botModel) await c.db.query('select pg_advisory_xact_lock(hashtextextended(tenant()::text,352))')
}

async function settings(c: Context, projectId: string): Promise<AutomationSettings> {
  await project(c, projectId)
  const result = await c.db.query<AutomationSettings>(
    `select
    jsonb_build_object('id',m.actor_id,'name',m.name,'username',b.username,'kind',b.kind,'role',m.role) as bot,
    $1::uuid as "projectId",coalesce(p.version,0) as version,coalesce(p.allowed,$2::text[]) as allowed,
    (b.state='active' and m.status='active' and m.role='member' and not exists(
      select from project_roles where actor_id=m.actor_id and project_id=$1 and role='none')) as "projectAccess"
    from bots b join members m using (workspace_id,actor_id)
    left join au_permissions p on p.workspace_id=b.workspace_id and p.project_id=$1 where b.kind='automation'`,
    [projectId, automationAction.options],
  )
  if (!result.rows[0]) fail(409, 'AUTOMATION_BOT_REQUIRED')
  return result.rows[0]
}

export function permissions(add: Register) {
  add('GET', '/automation/settings', (c) => settings(c, parse(id, c.query.projectId)))
  add(
    'POST',
    '/automation/permissions',
    async (c) => {
      const { projectId, version, allowed, reason } = parse(automationPermissions, c.body)
      if (new Set(allowed).size !== allowed.length) fail(400, 'DUPLICATE_ACTION')
      await lockRules(c)
      const current = await settings(c, projectId)
      if (current.version !== version) fail(409, 'AUTOMATION_VERSION_CONFLICT')
      await c.db.query(
        `insert into au_permissions(project_id,version,allowed) values ($1,$2,$3)
      on conflict(workspace_id,project_id) do update set version=excluded.version,allowed=excluded.allowed`,
        [projectId, version + 1, allowed],
      )
      await c.event('automation.permissions.changed', null, {
        projectId,
        botId: current.bot.id,
        previous: current.allowed,
        allowed,
        version: version + 1,
        reason,
      })
      return { ...current, version: version + 1, allowed }
    },
    'admin',
  )
}

export async function permitAction(c: Context, projectId: string, action: string) {
  if (!c.workspace.botModel) return
  const { allowed, projectAccess } = await settings(c, projectId)
  if (!projectAccess || !allowed.some((a) => a === action)) fail(403, 'AUTOMATION_ACTION_DENIED')
}
