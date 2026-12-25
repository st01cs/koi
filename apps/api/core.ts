import { structure, withDocument } from './document.ts'
export { withDocument } from './document.ts'
import { randomUUID } from 'node:crypto'
import { read, put } from './storage.ts'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import type { Actor, Workspace, Issue, RecordItem, Project } from '../../packages/contracts/index.ts'
export type Json = Record<string, unknown>
export type Context = {
  db: PoolClient
  actor: Actor
  workspace: Workspace
  body: Json
  params: Record<string, string>
  query: Record<string, string>
  admin: boolean
  manualDispatch?: boolean
  automaticDispatch?: boolean
  migrating: boolean
  issue: (ref: string, lock?: boolean) => Promise<Issue>
  record: (kind: string, data: Json, issueId?: string | null, projectId?: string | null) => Promise<RecordItem>
  event: (action: string, issueId?: string | null, data?: Json) => Promise<void>
  create: (input: Json) => Promise<Issue>
  update: (ref: string, input: Json) => Promise<Issue>
}
export type Register = (
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT',
  path: string,
  fn: (c: Context) => Promise<unknown>,
  access?: 'admin',
) => void
export class Fault extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message)
  }
}
export function fail(status: number, code: string, message = code, details?: unknown): never {
  throw new Fault(status, code, message, details)
}
export function camel<T>(row: unknown): T {
  return Object.fromEntries(
    Object.entries(row as Json).map(([k, v]) => [
      k.replace(/_([a-z])/g, (_, s: string) => s.toUpperCase()),
      v instanceof Date ? v.toISOString() : v,
    ]),
  ) as T
}
export const readiness = `(i.status not in ('Done','Canceled','Backlog') and not exists(select from unnest(i.blocked_by) d where not exists(select from issues b where b.id=d and b.status='Done')) and not exists(select from records r where r.issue_id=i.id and r.kind in ('blocker','decision') and r.data->>'status'='open' and r.data->>'blocking'='true')) as ready`
export function context(db: PoolClient, actor: Actor, workspace: Workspace): Context {
  const c: Context = {
    db,
    actor,
    workspace,
    admin: actor.role === 'admin' && (!workspace.botModel || actor.type === 'human'),
    migrating: false,
    params: {},
    query: {},
    body: {},
    async issue(ref, lock = false) {
      const row = (
        await db.query(
          `select i.*,${readiness} from issues i where ${z.uuid().safeParse(ref).success ? 'i.id=$1' : 'i.key=upper($1)'} ${lock ? 'for update of i' : ''}`,
          [ref],
        )
      ).rows[0]
      if (!row) fail(404, 'ISSUE_NOT_FOUND')
      return camel(row)
    },
    async event(action, issueId = null, data = {}) {
      if (c.migrating) return
      const projectId = issueId
        ? (await db.query('select project_id from issues where id=$1', [issueId])).rows[0]?.project_id
        : data.projectId
      await db.query(`insert into events(action,actor_id,issue_id,data,project_id) values($1,$2,$3,$4,$5)`, [
        action,
        c.actor.id,
        issueId,
        c.workspace.botModel ? { ...data, schemaVersion: 2, actorType: c.actor.type } : data,
        projectId ?? null,
      ])
    },
    async record(kind, data, issueId = null, projectId = null) {
      if (issueId) projectId = (await c.issue(issueId)).projectId
      const row = (
        await db.query(
          'insert into records(kind,actor_id,issue_id,project_id,data) values($1,$2,$3,$4,$5) returning *',
          [kind, c.actor.id, issueId, projectId, withDocument(kind, data)],
        )
      ).rows[0]
      await c.event('record.' + kind, issueId, { recordId: row.id, projectId })
      if (kind === 'comment' && issueId && !c.migrating) {
        const issue = await c.issue(issueId)
        const recipients = new Set([issue.assigneeId, ...(Array.isArray(data.mentions) ? data.mentions : [])])
        for (const id of recipients) if (id && id !== c.actor.id) await notify(c, issue, id, `${issue.key} · 新评论`)
      }
      return camel(row)
    },
    create: (input) => writeIssue(c, input),
    update: (ref, input) => writeIssue(c, input, ref),
  }
  return c
}
async function notify(c: Context, issue: Issue, toId: string, title: string) {
  if (!c.migrating) await c.record('notification', { toId, title, read: false }, issue.id)
}
const strings = z.array(z.string().max(4096)).max(500)
const shape = z.object({
  projectId: z.uuid(),
  title: z.string().trim().min(1).max(1000),
  description: z.string().max(2000000),
  type: z.string().min(1).max(100),
  status: z.string().min(1),
  priority: z.string().max(100),
  assigneeId: z.uuid().nullable(),
  parentId: z.uuid().nullable(),
  labels: strings,
  blockedBy: z.array(z.uuid()).max(1000),
  sprintId: z.uuid().nullable(),
  rank: z.number(),
  criteria: strings,
  fields: z.record(z.string(), z.unknown()),
  version: z.int().optional(),
})
const workflow = z.object({
  statuses: strings.min(1),
  transitions: z.record(z.string(), strings),
  roles: z.record(z.string(), strings).optional(),
  required: strings.optional(),
  waitForChildren: z.boolean().optional(),
})
export const workflows = z.record(z.string(), workflow)
export type Configured = Project & { workflows: z.infer<typeof workflows> }
export async function project(c: Context, id: string): Promise<Configured> {
  const p = (await c.db.query('select * from projects where id=$1', [id])).rows[0]
  if (!p) fail(404, 'PROJECT_NOT_FOUND')
  return camel(p)
}
async function checkLinks(c: Context, id: string | null, parentId: string | null, blockedBy: string[]) {
  const targets = [...new Set(parentId ? [parentId, ...blockedBy] : blockedBy)]
  if (!targets.length) return
  if ((await c.db.query('select 1 from issues where id=any($1)', [targets])).rowCount !== targets.length)
    fail(422, 'INVALID_LINK')
  if (parentId && id) {
    const loop = (
      await c.db.query(
        `with recursive ancestors(id,parent_id,path) as (
 select id,parent_id,array[key] from issues where id=$1 union all select i.id,i.parent_id,a.path||i.key from issues i join ancestors a on i.id=a.parent_id where a.id<>$2)
 select path from ancestors where id=$2`,
        [parentId, id],
      )
    ).rows[0]
    if (loop) fail(409, 'CYCLIC_WAIT', '父子关系成环', { path: loop.path })
  }
}
export async function checkWaits(c: Context, origin: string) {
  const parents = new Map<string, string>(),
    keys = new Map<string, string>()
  let frontier = [origin]
  while (frontier.length) {
    const { rows } = await c.db.query<{ id: string; key: string; waiting: string[] }>(
      `select i.id,i.key,i.blocked_by || case when p.workflows->i.type->>'waitForChildren'='true' then array(select x.id from issues x where x.parent_id=i.id) else '{}'::uuid[] end as waiting from issues i join projects p on p.id=i.project_id where i.id=any($1)`,
      [frontier],
    )
    frontier = []
    for (const row of rows) {
      keys.set(row.id, row.key)
      for (const target of row.waiting) {
        if (target === origin) {
          const path = [origin]
          let node: string | undefined = row.id
          while (node) {
            path.unshift(node)
            node = parents.get(node)
          }
          fail(409, 'CYCLIC_WAIT', '强制等待关系成环', { path: path.map((i) => keys.get(i)) })
        }
        if (!parents.has(target)) {
          parents.set(target, row.id)
          frontier.push(target)
        }
      }
    }
  }
}
async function writeIssue(c: Context, input: Json, ref?: string) {
  const { db } = c
  if (input.parentId !== undefined || input.blockedBy !== undefined || (ref && input.type !== undefined))
    await db.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [c.workspace.id])
  const old = ref ? await c.issue(ref, true) : null
  if (old && input.version !== undefined && input.version !== old.version)
    fail(409, 'VERSION_CONFLICT', '请刷新后重试', { version: old.version })
  const p = await project(c, old?.projectId ?? z.uuid().parse(input.projectId))
  const w = p.workflows[String(input.type ?? old?.type ?? 'Task')]
  const states = w?.statuses ?? p.statuses
  const next = shape.parse({
    description: '',
    type: 'Task',
    status: states.includes('To Do') ? 'To Do' : states[0],
    priority: 'Medium',
    assigneeId: null,
    parentId: null,
    labels: [],
    blockedBy: [],
    sprintId: null,
    rank: Date.now(),
    criteria: [],
    fields: {},
    ...old,
    ...input,
    projectId: p.id,
  })
  const { status, assigneeId, blockedBy, parentId, criteria, fields, sprintId } = next
  if (!c.migrating && JSON.stringify(fields.jira) !== JSON.stringify(old?.fields.jira))
    fail(403, 'PROTECTED_MIGRATION_METADATA')
  if (!states.includes(status)) fail(422, 'UNKNOWN_STATUS', status)
  if (!c.migrating && old && old.status !== status) {
    if (!(w?.transitions ?? p.transitions)[old.status]?.includes(status))
      fail(409, 'INVALID_TRANSITION', `${old.status} → ${status}`)
    if (w?.roles?.[status] && !w.roles[status].includes(c.actor.role)) fail(403, 'TRANSITION_FORBIDDEN')
  }
  if (
    sprintId &&
    (!old || old.sprintId !== sprintId) &&
    !(
      await db.query(
        `select from records where id=$1 and project_id=$2 and kind='sprint' and data->>'status' in ('planned','active') for share`,
        [sprintId, p.id],
      )
    ).rowCount
  )
    fail(422, 'SPRINT_UNAVAILABLE')
  if (
    assigneeId &&
    assigneeId !== old?.assigneeId &&
    !(
      await db.query(
        `select from members where actor_id=$1 and agent_active(actor_id) and status='active' and role in ('member','admin') and not exists(select from project_roles where actor_id=$1 and project_id=$2 and role='none') and (not $3 or type='human' or actor_id in(select actor_id from bots where state='active' and kind='ordinary')) for share`,
        [assigneeId, p.id, !!c.workspace.botModel],
      )
    ).rowCount
  )
    fail(422, 'INVALID_ASSIGNEE')
  if (input.blockedBy !== undefined || input.parentId !== undefined)
    await checkLinks(c, old?.id ?? null, parentId, blockedBy)
  const revised =
    !!old &&
    (['description', 'title', 'criteria', 'type', 'fields', 'blockedBy', 'parentId'] as const).some(
      (k) => JSON.stringify(next[k]) !== JSON.stringify(old[k]),
    )
  if (!c.migrating && status === 'Done' && (!old || old.status !== status || revised)) {
    if (
      old &&
      w?.waitForChildren &&
      (await db.query(`select from issues where parent_id=$1 and status not in ('Done','Canceled') limit 1`, [old.id]))
        .rowCount
    )
      fail(409, 'CHILDREN_OPEN')
    if (w?.required?.some((key) => !fields[key])) fail(409, 'MISSING_REQUIRED_FIELD')
    if (
      blockedBy.length &&
      (await db.query(`select count(*)::int as n from issues where id=any($1) and status='Done'`, [blockedBy])).rows[0]
        .n !== blockedBy.length
    )
      fail(409, 'DEPENDENCY_BLOCKED')
    if (
      old &&
      (
        await db.query(
          `select from records where issue_id=$1 and kind in ('decision','blocker') and data->>'status'='open' and data->>'blocking'='true'`,
          [old.id],
        )
      ).rowCount
    )
      fail(409, 'BLOCKED')
    const review =
      old &&
      (
        await db.query(`select data from records where issue_id=$1 and kind='submission' order by id desc limit 1`, [
          old.id,
        ])
      ).rows[0]?.data
    if (
      (criteria.length || review) &&
      (!review ||
        revised ||
        review.status !== 'approved' ||
        review.revision !== old?.revision ||
        (criteria.length && !review.verified))
    )
      fail(409, 'REVIEW_REQUIRED')
  }
  const changed = assigneeId !== (old?.assigneeId ?? null)
  const assignment = changed ? (assigneeId ? 'pending' : 'unassigned') : (old?.assignment ?? 'unassigned')
  const args = [
    next.title,
    next.description,
    next.type,
    status,
    next.priority,
    assigneeId,
    assignment,
    parentId,
    next.labels,
    blockedBy,
    sprintId,
    next.rank,
    criteria,
    fields,
  ]
  let id: string
  if (old) {
    id = old.id
    await db.query(
      `update issues set title=$1,description=$2,type=$3,status=$4,priority=$5,assignee_id=$6,assignment=$7,parent_id=$8,labels=$9,blocked_by=$10,sprint_id=$11,rank=$12,criteria=$13,fields=$14,version=version+1,revision=revision+$15,updated_at=now() where id=$16`,
      [...args, revised ? 1 : 0, id],
    )
    if (changed || ['Done', 'Canceled'].includes(status))
      await db.query(
        `update runs set status='canceled',updated_at=now() where issue_id=$1 and status in ('running','suspended')`,
        [id],
      )
  } else {
    const count = (await db.query(`update projects set counter=counter+1 where id=$1 returning counter`, [p.id]))
      .rows[0].counter
    id = (
      await db.query(
        `insert into issues(title,description,type,status,priority,assignee_id,assignment,parent_id,labels,blocked_by,sprint_id,rank,criteria,fields,project_id,key) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) returning id`,
        [...args, p.id, `${p.key}-${count}`],
      )
    ).rows[0].id
  }
  if ((!old && next.description) || (old && old.description !== next.description))
    await db.query('update issues set description_doc=$2 where id=$1', [id, structure(next.description)])
  if (
    (input.blockedBy !== undefined || input.parentId !== undefined || input.type !== undefined) &&
    (blockedBy.length || w?.waitForChildren)
  )
    await checkWaits(c, id)
  const issue = await c.issue(id)
  const details = {
    key: issue.key,
    ...((old?.sprintId ?? null) !== sprintId ? { sprintMove: { from: old?.sprintId ?? null, to: sprintId } } : {}),
    version: issue.version,
    revision: issue.revision,
    status,
    assigneeId,
    projectId: p.id,
  }
  await c.event(!old ? 'issue.created' : old.status === status ? 'issue.updated' : 'issue.transitioned', id, details)
  if (changed) await c.event('issue.assigned', id, details)
  if ((changed || revised) && assigneeId)
    await notify(c, issue, assigneeId, `${issue.key} · ${changed ? '指派给你' : '工作说明已变更'}`)
  return issue
}

export async function saveFile(c: Context, issueId: string, name: string, buffer: Buffer, mime?: string) {
  await c.issue(issueId)
  if (!name || name.length > 255 || buffer.length > 20 * 1024 * 1024) fail(422, 'INVALID_ATTACHMENT')
  const object = randomUUID()
  await put(c.workspace.id, object, buffer)
  const record = await c.record(
    'attachment',
    { name, size: buffer.length, mime: mime ?? 'application/octet-stream' },
    issueId,
  )
  await c.db.query('insert into files(record_id,object_id) values ($1,$2)', [record.id, object])
  return record
}
export class Download {
  constructor(
    public file: Buffer,
    public name: string,
  ) {}
}
export async function download(c: Context) {
  const row = (
    await c.db.query(
      `select f.object_id,r.data from files f join records r on f.record_id=r.id join issues i on i.id=r.issue_id where f.record_id=$1`,
      [c.params.id],
    )
  ).rows[0]
  if (!row) fail(404, 'NOT_FOUND')
  return new Download(await read(c.workspace.id, row.object_id), row.data.name)
}
