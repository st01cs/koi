import { z } from 'zod'
import { camel, fail, type Context } from '../../apps/api/core.ts'

export const id = z.uuid()
export const label = z.string().trim().min(1).max(128)
export const tags = z.array(label).max(64).default([])
export const triggers = z.enum([
  'issue.created',
  'issue.assigned',
  'issue.transitioned',
  'dependency.resolved',
  'blocker.resolved',
  'decision.answered',
  'children.completed',
  'record.submission',
  'review.completed',
  'run.lost',
  'issue.updated',
])
export const allowed = `(not exists(select 1 from au_controls p where p.paused and (p.project_id is null or p.project_id=__project__)))`
export function active(projectColumn: string) {
  return allowed.replace('__project__', projectColumn)
}
export function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw)
  if (!result.success)
    fail(
      400,
      'INVALID_INPUT',
      'Invalid automation parameters',
      result.error.issues.map((i) => i.path.join('.')),
    )
  return result.data
}
export function param(c: Context) {
  return parse(id, c.params.id)
}
export function row<T = Record<string, unknown>>(rows: unknown[]): T {
  if (!rows[0]) fail(404, 'NOT_FOUND')
  return camel<T>(rows[0])
}
export async function list(c: Context, sql: string, params: unknown[] = []) {
  const { rows } = await c.db.query(sql, params)
  return { items: rows.map((r) => camel(r)), total: rows.length }
}
export async function project(c: Context, projectId: string) {
  if (!(await c.db.query('select 1 from projects where id=$1', [projectId])).rowCount) fail(404, 'PROJECT_NOT_FOUND')
}
export async function member(c: Context, actorId: string, agent = false) {
  const result = await c.db.query(
    `select type,role,capabilities from members where actor_id=$1 and status='active'
      and (not $2 or type='human' or actor_id in (select actor_id from bots where kind='ordinary' and state='active'))`,
    [actorId, !!c.workspace.botModel],
  )
  const m = result.rows[0]
  if (!m || (agent && (m.type !== (c.workspace.botModel ? 'bot' : 'agent') || !['member', 'admin'].includes(m.role))))
    fail(403, 'INELIGIBLE_ACTOR')
  return m as { type: string; role: string; capabilities: string[] }
}
export async function unpaused(c: Context, projectId: string) {
  if (!(await c.db.query(`select 1 where ${active('$1::uuid')}`, [projectId])).rowCount) fail(409, 'AUTOMATION_PAUSED')
}
export async function notify(
  c: Context,
  issueId: string | null,
  projectId: string | null,
  toId: string,
  title: string,
) {
  await c.record('notification', { toId, title, read: false, status: 'open' }, issueId, projectId)
}
export function enabled(issue: { fields: Record<string, unknown> }) {
  const jira = issue.fields.jira
  return !(jira && typeof jira === 'object' && 'automation' in jira && jira.automation === false)
}
export async function authorized(c: Context, actorId: string, projectId: string, admin: boolean) {
  const access = await c.db.query(
    `select 1 from members m where m.actor_id=$1 and m.status='active' and m.role=any($3::text[]) and not exists(select from project_roles p where p.actor_id=m.actor_id and p.project_id=$2 and p.role='none') for share of m`,
    [actorId, projectId, admin ? ['admin'] : ['member', 'admin']],
  )
  if (!access.rowCount) fail(403, 'AUTOMATION_FORBIDDEN')
}
