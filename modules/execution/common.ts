import { z } from 'zod'
import { camel, fail, type Context } from '../../apps/api/core.ts'
import type { Issue, RecordItem } from '../../packages/contracts/index.ts'

export const text = z.string().trim().min(1).max(16000)
export const references = z.array(z.string().trim().min(1).max(2048)).max(100)
export const version = z.int().positive().optional()
export const uuid = z.uuid().toLowerCase()
export function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input)
  if (!result.success)
    fail(
      400,
      'INVALID_INPUT',
      'Invalid execution input',
      result.error.issues.map((i) => i.path),
    )
  return result.data
}

export type Member = { role: string; status: string; capabilities: string[]; capacity: number }
export async function member(c: Context, id = c.actor.id, lock: 'read' | 'share' | 'exclusive' = 'share') {
  const clause = lock === 'exclusive' ? 'for update' : lock === 'share' ? 'for share' : ''
  const row = (
    await c.db.query<Member>(
      `select role,status,capabilities,capacity from members
    where workspace_id=$1 and actor_id=$2 and workspace_id=tenant() and principal()=$3 ${clause}`,
      [c.workspace.id, id, c.actor.id],
    )
  ).rows[0]
  if (
    row?.status !== 'active' ||
    !['admin', 'member', 'viewer'].includes(row.role) ||
    (lock !== 'read' && row.role === 'viewer')
  )
    fail(403, 'MEMBER_INELIGIBLE')
  return row
}
export function isAdmin(c: Context, m: Member) {
  return c.admin && m.role === 'admin'
}
export function capable(m: Member, issue: Issue) {
  const skills = issue.fields.requiredCapabilities ?? []
  return Array.isArray(skills) && skills.every((skill) => m.capabilities.includes(skill))
}
export async function load(c: Context) {
  return (
    (
      await c.db.query<{ active: number }>(
        `select count(*)::int active from runs where workspace_id=$1
    and actor_id=$2 and status='running' and lease_until>clock_timestamp()`,
        [c.workspace.id, c.actor.id],
      )
    ).rows[0]?.active ?? 0
  )
}
export function checkVersion(issue: Issue, expected: number | undefined) {
  if (expected !== undefined && issue.version !== expected)
    fail(409, 'VERSION_CONFLICT', 'Issue changed', { version: issue.version })
}
export function terminal(issue: Issue) {
  return ['Done', 'Canceled'].includes(issue.status)
}
export async function ready(c: Context, issue: Issue) {
  // A row lock may have waited behind a blocker change. Refresh the joined readiness snapshot.
  return (await c.issue(issue.id)).ready
}

export async function lockedRecord(c: Context, kinds: string[]) {
  const id = parse(uuid, c.params.id)
  const args = [c.workspace.id, id, kinds]
  const sql = 'from records where workspace_id=$1 and id=$2 and kind=any($3::text[])'
  const issueId = (await c.db.query(`select issue_id ${sql}`, args)).rows[0]?.issue_id
  if (!issueId) fail(404, 'RECORD_NOT_FOUND')
  const issue = await c.issue(issueId, true)
  const row = (await c.db.query(`select * ${sql} and issue_id=$4 for update`, [...args, issueId])).rows[0]
  if (!row) fail(404, 'RECORD_NOT_FOUND')
  return { issue, record: camel<RecordItem>(row) }
}
export async function changeRecord(c: Context, record: Pick<RecordItem, 'id'>, patch: Record<string, unknown>) {
  const row = (
    await c.db.query(
      `update records set data=data || $3::jsonb, updated_at=clock_timestamp()
    where workspace_id=$1 and id=$2 returning *`,
      [c.workspace.id, record.id, patch],
    )
  ).rows[0]
  if (!row) fail(409, 'RECORD_CONFLICT')
  return camel<RecordItem>(row)
}
export async function notify(c: Context, issue: Issue, toId: string, title: string, task?: RecordItem) {
  if (c.migrating) return
  await c.record(
    'notification',
    {
      toId,
      title: `${issue.key} ${title}`,
      read: false,
      ...(task && { status: 'open', recordId: task.id, kind: task.kind }),
    },
    issue.id,
    issue.projectId,
  )
}
export async function completeTask(c: Context, task: Pick<RecordItem, 'id' | 'issueId'>) {
  await c.db.query(
    `update records set data=data || '{"status":"resolved"}'::jsonb,updated_at=clock_timestamp()
    where workspace_id=$1 and issue_id=$2 and kind='notification' and data->>'recordId'=$3 and data->>'status'='open'`,
    [c.workspace.id, task.issueId, task.id],
  )
}

export async function recipient(c: Context, issue: Issue, id: string) {
  const target = await member(c, id)
  const denied = await c.db.query(
    `select 1 from project_roles where workspace_id=$1 and actor_id=$2 and project_id=$3 and role='none'
    union all select 1 from members m where $4 and m.workspace_id=$1 and m.actor_id=$2 and m.type<>'human'
      and not exists(select from bots b where b.actor_id=m.actor_id and b.workspace_id=m.workspace_id and b.kind='ordinary' and b.state='active')`,
    [c.workspace.id, id, issue.projectId, !!c.workspace.botModel],
  )
  if (denied.rowCount) fail(403, 'MEMBER_INELIGIBLE')
  return target
}
