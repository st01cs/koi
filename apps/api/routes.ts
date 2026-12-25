import { contentSummary, parseContent, readContent, readPreviews, saveContent } from '../../modules/content/index.ts'
import { contentDetail } from './thread-content.ts'
import { withDocument } from './document.ts'
import { register as identities, registerProfile } from './agents.ts'
import { z } from 'zod'
import { createHash, randomBytes } from 'node:crypto'
import {
  checkWaits,
  camel,
  download,
  fail,
  project,
  readiness,
  saveFile,
  workflows,
  type Context,
  type Register,
} from './core.ts'
import type { Actor, RecordItem } from '../../packages/contracts/index.ts'
export const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const name = z.string().trim().min(1).max(140)
const roles = z.enum(['admin', 'member', 'viewer', 'none'])
const caps = z.array(name).max(100)
const data = z.record(z.string(), z.unknown())
const id = z.uuid()
const states = ['Backlog', 'To Do', 'In Progress', 'In Review', 'Done', 'Canceled']
const page = <T>(items: T[]) => ({ items, total: items.length })
export const actorColumns = 'actor_id as id,name,type,role,status,capabilities,capacity'
export async function grant(c: Context, actorId: string) {
  const { scope, days } = z
    .object({ scope: z.enum(['read', 'write']).default('write'), days: z.int().min(1).max(365).default(90) })
    .parse(c.body)
  const token = randomBytes(32).toString('base64url')
  await c.db.query(
    `insert into credentials(digest,actor_id,space_id,scope,expires_at) values ($1,$2,$3,$4,now()+make_interval(days=>$5))`,
    [digest(token), actorId, c.workspace.id, scope, days],
  )
  await c.event('credential.issued', null, { actorId, scope, days })
  return { token }
}
async function revoke(c: Context) {
  const actorId = id.parse(c.params.id)
  if (
    !(
      await c.db.query(
        `select from members where actor_id=$1 and type='agent' and actor_id<> (select system_id from spaces where id=tenant()) for update`,
        [actorId],
      )
    ).rowCount
  )
    fail(404, 'AGENT_NOT_FOUND')
  await c.db.query('delete from credentials where actor_id=$1 and space_id=tenant()', [actorId])
  await c.event('credential.revoked', null, { actorId })
  return { revoked: true }
}
const editable = z.enum(['doc', 'comment', 'sprint', 'filter', 'team', 'release', 'worklog', 'component', 'link'])
function pagination(c: Context) {
  return [
    z.coerce
      .number()
      .int()
      .min(1)
      .max(2000)
      .parse(c.query.limit ?? 500),
    z.coerce
      .number()
      .int()
      .min(0)
      .parse(c.query.offset ?? 0),
  ]
}
// Read-only attribution is not membership or permission to assign work.
function managedActor(table: 'records' | 'events', c: Context) {
  return c.workspace.botModel
    ? `,(select username from bots where actor_id=${table}.actor_id and kind<>'ordinary') as managed_actor`
    : ''
}
function commentInput(kind: string, data: Record<string, unknown>, content: unknown) {
  if (kind !== 'comment') {
    if (content !== undefined) fail(400, 'COMMENT_REQUIRED')
    return { data }
  }
  const { content: nested, ...fields } = data
  if (nested !== undefined && content !== undefined) fail(400, 'DUPLICATE_CONTENT')
  if (nested === undefined && content === undefined) return { data: fields }
  const document = parseContent(nested === undefined ? content : nested)
  return { data: { ...fields, body: contentSummary(document) }, document }
}
async function records(c: Context, inbox = false) {
  const q = c.query
  const { rows } = await c.db.query(
    `select *${managedActor('records', c)},count(*) over()::int as total from records where ($1::text is null or kind=$1) and ($2::uuid is null or issue_id=$2) and ($3::uuid is null or project_id=$3) and (kind<>'notification' or data->>'toId'=$4) and (kind not in ('memory','filter') or actor_id=$4::uuid or data->>'shared'='true') and ($5::text is null or data::text ilike '%'||$5||'%') order by id desc limit $6 offset $7`,
    [inbox ? 'notification' : q.kind, q.issueId, q.projectId, c.actor.id, q.q, ...pagination(c)],
  )
  const owners = rows.filter((row) => row.kind === 'comment' || row.kind === 'submission')
  const documents = await readPreviews(
    c,
    owners.map((row) => ({ recordId: row.id })),
  )
  for (const row of owners) {
    delete row.data.content
    const document = documents.get(row.id)
    delete row.data.contentDeferred
    if (document && 'deferred' in document) row.data.contentDeferred = true
    else if (document) row.data.content = document
  }
  return { items: rows.map(camel), total: rows[0]?.total ?? 0 }
}
async function list(c: Context) {
  const q = c.query
  const columns: Record<string, string> = {
    projectId: 'project_id',
    status: 'status',
    type: 'type',
    assigneeId: 'assignee_id',
    priority: 'priority',
    sprintId: 'sprint_id',
    parentId: 'parent_id',
  }
  const clauses = ['true']
  const args: unknown[] = []
  const param = (x: unknown) => '$' + args.push(x)
  for (const [key, col] of Object.entries(columns))
    if (q[key]) clauses.push(q[key] === 'null' ? `i.${col} is null` : `i.${col}=${param(q[key])}`)
  if (q.label) clauses.push(`${param(q.label)}=any(i.labels)`)
  if (q.q) {
    const terms = z.array(z.string()).max(24).parse(z.string().max(2048).parse(q.q).trim().split(/\s+/))
    for (const term of terms)
      clauses.push(
        `strpos(lower(concat_ws(' ',i.key,i.title,i.description,i.fields::text,array_to_string(i.labels,' '),array_to_string(i.criteria,' '))),lower(${param(term)}))>0`,
      )
  }
  if (q.field) clauses.push(`i.fields->>(${param(q.field)}::text)=${param(q.value)}`)
  const sort = (
    { title: 'title', rank: 'rank', createdAt: 'created_at', updatedAt: 'updated_at', priority: 'priority' } as Record<
      string,
      string
    >
  )[q.sort ?? 'rank']
  if (typeof sort !== 'string') fail(400, 'INVALID_SORT')
  const orderBy =
    sort === 'priority' ? `array_position(array['Urgent','High','Medium','Low','None'],i.priority)` : `i.${sort}`
  const { rows } = await c.db.query(
    `select i.*,${readiness},count(*) over()::int total from issues i where ${clauses.join(' and ')} order by ${orderBy} ${q.order === 'desc' ? 'desc' : 'asc'},i.rank,i.id limit $${args.length + 1} offset $${args.length + 2}`,
    [...args, ...pagination(c)],
  )
  return { items: rows.map(camel), total: rows[0]?.total ?? 0 }
}
export function register(add: Register) {
  identities(add)
  add('GET', '/capabilities', async (c) =>
    page(['read', ...(c.actor.role === 'viewer' ? [] : ['write', 'execute']), ...(c.admin ? ['admin', 'import'] : [])]),
  )
  add('GET', '/actors', async (c) =>
    page(
      (
        await c.db.query(
          `select ${actorColumns} from members where actor_id<>(select system_id from spaces where id=tenant()) and (not $1 or type='human' or actor_id in(select actor_id from bots where kind='ordinary')) order by created_at`,
          [!!c.workspace.botModel],
        )
      ).rows,
    ),
  )
  add(
    'POST',
    '/members',
    async (c) => {
      const email = z.email().parse(c.body.email)
      const row = (
        await c.db.query(
          `insert into members(actor_id,name,type,role) select id::uuid,name,'human',$2 from "user" where lower(email)=lower($1) returning ${actorColumns}`,
          [email, roles.parse(c.body.role ?? 'member')],
        )
      ).rows[0]
      if (!row) fail(404, 'USER_NOT_FOUND')
      if (c.workspace.botModel)
        await c.db.query(`insert into actor_handles(actor_id,username) values ($1,'user-'||left($1::uuid::text,12))`, [
          row.id,
        ])
      await c.event('member.added', null, { actorId: row.id })
      return row
    },
    'admin',
  )
  add(
    'POST',
    '/agents',
    async (c) => {
      const actor = (
        await c.db.query<Actor>(
          `insert into members(type,name,role,capabilities) values('agent',$1,$2,$3) returning ${actorColumns}`,
          [name.parse(c.body.name), roles.parse(c.body.role ?? 'none'), caps.parse(c.body.capabilities ?? [])],
        )
      ).rows[0]!
      await registerProfile(c, actor.id, actor.name)
      await c.event('agent.created', null, { actorId: actor.id })
      return { actor, ...(await grant(c, actor.id)) }
    },
    'admin',
  )
  add('POST', '/tokens', async (c) => {
    if (c.actor.type !== 'human') fail(403, 'HUMAN_ONLY')
    return grant(c, c.actor.id)
  })
  add(
    'POST',
    '/agents/:id/token',
    async (c) => {
      await revoke(c)
      return grant(c, c.params.id!)
    },
    'admin',
  )
  add('DELETE', '/agents/:id/token', revoke, 'admin')
  add('POST', '/agents/:id/revoke', revoke, 'admin')
  add(
    'PATCH',
    '/actors/:id',
    async (c) => {
      const input = z
        .object({
          role: roles.optional(),
          status: z.enum(['active', 'suspended']).optional(),
          capabilities: caps.optional(),
          reason: name.optional(),
        })
        .parse(c.body)
      if (c.params.id === c.actor.id) fail(403, 'SELF_CHANGE')
      const actor = (
        await c.db.query(
          `update members set project_only=case when $2::text is null then project_only else false end,role=coalesce($2,role),status=coalesce($3,status),capabilities=coalesce($4,capabilities),updated_at=now() where actor_id=$1 and actor_id<>(select system_id from spaces where id=tenant()) returning ${actorColumns}`,
          [c.params.id, input.role, input.status, input.capabilities],
        )
      ).rows[0]
      if (!actor) fail(404, 'ACTOR_NOT_FOUND')
      if (c.workspace.botModel && actor.type !== 'human') fail(403, 'USE_BOT_LIFECYCLE')
      if (
        c.workspace.botModel &&
        (actor.status !== 'active' || !['member', 'admin'].includes(actor.role)) &&
        (
          await c.db.query(
            `select from bots b where b.kind='ordinary' and $1=any(maintainer_ids) and state<>'archived' and not exists(select from members m where m.actor_id=any(b.maintainer_ids) and m.type='human' and m.status='active' and m.role in ('member','admin'))`,
            [actor.id],
          )
        ).rowCount
      )
        fail(409, 'LAST_MAINTAINER')
      if (actor.status === 'suspended' || ['none', 'viewer'].includes(actor.role)) {
        await c.db.query(
          `update runs set status='canceled',updated_at=now() where actor_id=$1 and status in ('running','suspended')`,
          [actor.id],
        )
        if (actor.status === 'suspended')
          await c.db.query('delete from credentials where actor_id=$1 and space_id=tenant()', [actor.id])
      }
      await c.event('actor.updated', null, { actorId: actor.id, ...input })
      return actor
    },
    'admin',
  )
  add('GET', '/projects', async (c) =>
    page((await c.db.query('select * from projects order by created_at')).rows.map(camel)),
  )
  add(
    'POST',
    '/projects',
    async (c) => {
      const key = name.parse(c.body.key).toUpperCase()
      if (!/^[A-Z][A-Z0-9_]{0,15}$/.test(key)) fail(422, 'INVALID_KEY')
      const allowed = Object.fromEntries(states.map((s) => [s, states.filter((t) => s !== t)]))
      const row = (
        await c.db.query('insert into projects(name,key,statuses,transitions) values ($1,$2,$3,$4) returning *', [
          name.parse(c.body.name),
          key,
          states,
          allowed,
        ])
      ).rows[0]
      await c.event('project.created', null, { projectId: row.id })
      return camel(row)
    },
    'admin',
  )
  add(
    'PATCH',
    '/projects/:id',
    async (c) => {
      await c.db.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [c.workspace.id])
      const p = await project(c, c.params.id!)
      const input = z
        .object({ name, statuses: z.array(name).min(1), transitions: z.record(name, z.array(name)), workflows })
        .parse({ ...p, ...c.body })
      if (
        (
          await c.db.query('select from issues where project_id=$1 and not(status=any($2)) and not(type=any($3))', [
            p.id,
            input.statuses,
            Object.keys(input.workflows),
          ])
        ).rowCount
      )
        fail(409, 'STATUS_IN_USE')
      const row = (
        await c.db.query(
          'update projects set name=$2,statuses=$3,transitions=$4,workflows=$5,updated_at=now() where id=$1 returning *',
          [p.id, input.name, input.statuses, input.transitions, input.workflows],
        )
      ).rows[0]
      for (const [type, workflow] of Object.entries(input.workflows))
        if (workflow.waitForChildren && !p.workflows[type]?.waitForChildren) {
          const parents = await c.db.query(
            'select id from issues i where project_id=$1 and type=$2 and exists(select from issues child where child.parent_id=i.id)',
            [p.id, type],
          )
          for (const item of parents.rows) await checkWaits(c, item.id)
        }
      await c.event('project.updated', null, { projectId: p.id })
      return camel(row)
    },
    'admin',
  )
  add(
    'POST',
    '/projects/:id/roles',
    async (c) => {
      const { actorId, role } = z.object({ actorId: id, role: z.enum(['member', 'none']) }).parse(c.body)
      if (actorId === c.actor.id) fail(403, 'SELF_CHANGE')
      if (
        c.workspace.botModel &&
        !(
          await c.db.query(
            `select from members where actor_id=$1 and (type='human' or (type='bot' and actor_id in(select actor_id from bots where kind='ordinary'))) and status='active'`,
            [actorId],
          )
        ).rowCount
      )
        fail(422, 'INVALID_MEMBER')
      await project(c, c.params.id!)
      if (role === 'member')
        await c.db.query(`update members set project_only=true,role='member' where actor_id=$1 and role='none'`, [
          actorId,
        ])
      await c.db.query(
        'insert into project_roles(project_id,actor_id,role) values($1,$2,$3) on conflict(workspace_id,project_id,actor_id) do update set role=excluded.role',
        [c.params.id, actorId, role],
      )
      if (role === 'none')
        await c.db.query(
          `update runs set status='canceled' where actor_id=$1 and issue_id in(select id from issues where project_id=$2) and status in ('running','suspended')`,
          [actorId, c.params.id],
        )
      await c.event('project.grant', null, { projectId: c.params.id, actorId, role })
      return { actorId, role }
    },
    'admin',
  )
  add('GET', '/issues', list)
  add('GET', '/issues/:ref', (c) => c.issue(c.params.ref!))
  add('POST', '/issues', (c) => c.create(c.body))
  add('PATCH', '/issues/:ref', (c) => c.update(c.params.ref!, c.body))
  add('POST', '/issues/:ref/transition', (c) =>
    c.update(c.params.ref!, {
      status: name.parse(c.body.status),
      ...(c.body.version !== undefined ? { version: c.body.version } : {}),
    }),
  )
  add('GET', '/issues/:ref/actions', async (c) => {
    const i = await c.issue(c.params.ref!)
    return page(
      c.actor.role === 'viewer'
        ? ['read']
        : [
            ...(!i.assigneeId
              ? ['claim']
              : i.assigneeId === c.actor.id
                ? i.assignment === 'pending'
                  ? ['accept', 'decline']
                  : ['start', 'release']
                : []),
            'comment',
            'context',
          ],
    )
  })
  add(
    'POST',
    '/issues/:ref/delete-preview',
    async (c) => {
      const issue = await c.issue(c.params.ref!, true)
      return {
        key: issue.key,
        title: issue.title,
        version: issue.version,
        confirmation: await confirm(c, 'delete', [issue.id, issue.version], true),
      }
    },
    'admin',
  )
  add(
    'DELETE',
    '/issues/:ref',
    async (c) => {
      const issue = await c.issue(c.params.ref!, true)
      await confirm(c, 'delete', [issue.id, issue.version], false)
      if ((await c.db.query('select from issues where $1=any(blocked_by) or parent_id=$1', [issue.id])).rowCount)
        fail(409, 'ISSUE_LINKED')
      await c.event('issue.deleted', issue.id, { key: issue.key })
      await c.db.query('delete from issues where id=$1', [issue.id])
      return { id: issue.id }
    },
    'admin',
  )
  add('POST', '/issues/bulk', async (c) => {
    const { ids, changes, dryRun } = z
      .object({ ids: z.array(id).min(1).max(500), changes: data, dryRun: z.boolean().default(true) })
      .parse(c.body)
    const versions = []
    for (const ref of [...new Set(ids)].sort()) {
      const issue = await c.issue(ref, true)
      versions.push({ ref, version: issue.version })
    }
    const confirmation = await confirm(c, 'bulk', [versions, changes], dryRun)
    await c.db.query('savepoint preview')
    const items = []
    for (const { ref, version } of versions) items.push(await c.update(ref, { ...changes, version }))
    if (dryRun) await c.db.query('rollback to preview')
    return { ...page(items), dryRun, confirmation }
  })
  add(
    'GET',
    '/audit',
    async (c) =>
      page(
        (
          await c.db.query(
            `select * from audit where ($1::text is null or request_id=$1) order by created_at desc limit $2 offset $3`,
            [c.query.requestId, ...pagination(c)],
          )
        ).rows.map(camel),
      ),
    'admin',
  )
  add('GET', '/issues/:ref/document', async (c) => {
    const issue = await c.issue(c.params.ref!)
    return page(
      (
        await c.db.query(
          'select * from document_versions where issue_id=$1 and record_id is null order by id desc limit $2 offset $3',
          [issue.id, ...pagination(c)],
        )
      ).rows.map(camel),
    )
  })
  add('GET', '/records/:id/content', (c) => contentDetail(c, { recordId: id.parse(c.params.id) }))
  add('GET', '/records/:id/document', async (c) =>
    page(
      (
        await c.db.query('select * from document_versions where record_id=$1 order by id desc limit $2 offset $3', [
          id.parse(c.params.id),
          ...pagination(c),
        ])
      ).rows.map(camel),
    ),
  )
  add('GET', '/records', (c) => records(c))
  add('GET', '/inbox', (c) => records(c, true))
  add('POST', '/records', async (c) => {
    const input = z
      .object({ kind: editable, issueId: id.nullish(), projectId: id.nullish(), data: data.optional() })
      .parse(c.body)
    if (input.projectId) await project(c, input.projectId)
    if (!input.data && c.body.content === undefined) fail(400, 'INVALID_INPUT')
    const { data: fields, document } = commentInput(input.kind, input.data ?? {}, c.body.content)
    if (input.kind === 'comment' && (!input.issueId || !fields.body)) fail(400, 'COMMENT_REQUIRED')
    const record = await c.record(input.kind, fields, input.issueId, input.projectId)
    if (document) await saveContent(c, { recordId: record.id }, document)
    return record
  })
  add('POST', '/inbox/:id/read', async (c) => {
    const row = (
      await c.db.query(
        `update records set data=data||$3::jsonb where id=$1 and kind='notification' and data->>'toId'=$2 returning *`,
        [c.params.id, c.actor.id, { read: c.body.read !== false }],
      )
    ).rows[0]
    if (!row) fail(404, 'NOT_FOUND')
    return camel(row)
  })
  for (const method of ['PATCH', 'DELETE'] as const)
    add(method, '/records/:id', async (c) => {
      const row = (await c.db.query('select * from records where id=$1 for update', [c.params.id])).rows[0]
      if (!row) fail(404, 'NOT_FOUND')
      const r = camel<RecordItem>(row)
      if (
        !editable.safeParse(r.kind).success ||
        (!c.admin && r.actorId !== c.actor.id && !['doc', 'sprint'].includes(r.kind))
      )
        fail(403, 'PROTECTED_RECORD')
      const { data: fields, document } = commentInput(r.kind, data.parse(c.body.data ?? {}), c.body.content)
      const patch = withDocument(r.kind, fields)
      if (r.kind === 'comment') {
        if (c.body.contentVersion !== undefined && c.body.contentVersion !== row.content_version)
          fail(409, 'VERSION_CONFLICT')
        if (method === 'PATCH') {
          if (r.actorId !== c.actor.id) fail(403, 'CONTENT_AUTHOR_REQUIRED')
          if (document || (await readContent(c, { recordId: r.id }))) {
            if (c.body.contentVersion === undefined && c.body.updatedAt === undefined) fail(409, 'VERSION_CONFLICT')
            if (typeof fields.body !== 'string' || !fields.body.trim()) fail(400, 'COMMENT_REQUIRED')
          }
        }
      }
      if (c.body.updatedAt !== undefined && c.body.updatedAt !== r.updatedAt) fail(409, 'VERSION_CONFLICT')
      if (r.kind === 'sprint') {
        if (patch.nextSprintId === r.id) fail(409, 'INVALID_NEXT_SPRINT')
        if (
          patch.status !== undefined &&
          patch.status !== r.data.status &&
          !(r.data.status === 'planned' && patch.status === 'active') &&
          !(r.data.status === 'active' && patch.status === 'closed')
        )
          fail(409, 'INVALID_SPRINT_TRANSITION')
        if (
          method === 'DELETE' &&
          (await c.db.query(`select from issues where sprint_id=$1 and status in ('Done','Canceled') limit 1`, [r.id]))
            .rowCount
        )
          fail(409, 'SPRINT_IN_USE')
      }
      if (r.kind === 'doc') await c.record('doc_version', { ...r.data, docId: r.id }, r.issueId, r.projectId)
      if (r.kind === 'sprint' && (patch.status === 'closed' || method === 'DELETE')) {
        const items = await c.db.query(
          `select id from issues where sprint_id=$1 and status not in ('Done','Canceled') order by id for update`,
          [r.id],
        )
        for (const item of items.rows) await c.update(item.id, { sprintId: patch.nextSprintId ?? null })
      }
      await c.event(`record.${r.kind}.${method === 'DELETE' ? 'deleted' : 'updated'}`, r.issueId, {
        recordId: r.id,
        projectId: r.projectId,
      })
      const updated = (
        await c.db.query(
          method === 'DELETE'
            ? 'delete from records where id=$1 returning *'
            : 'update records set data=data||$2::jsonb,updated_at=now() where id=$1 returning *',
          method === 'DELETE' ? [r.id] : [r.id, patch],
        )
      ).rows[0]
      if (method === 'PATCH' && document) await saveContent(c, { recordId: r.id }, document, updated.content_version)
      return camel(updated)
    })
  add('POST', '/files', (c) =>
    saveFile(
      c,
      id.parse(c.body.issueId),
      z.string().parse(c.body.name),
      Buffer.from(z.base64().parse(c.body.content), 'base64'),
      z.string().optional().parse(c.body.mime),
    ),
  )
  add('GET', '/files/:id', download)
  add('GET', '/events', async (c) =>
    page(
      (
        await c.db.query(
          `select *${managedActor('events', c)} from events where ($1::uuid is null or issue_id=$1) and seq>$2 order by seq ` +
            (c.query.after ? 'asc' : 'desc') +
            ' limit $3 offset $4',
          [c.query.issueId, c.query.after ?? 0, ...pagination(c)],
        )
      ).rows.map(camel),
    ),
  )
}

async function confirm(c: Context, action: string, scope: unknown, preview: boolean) {
  const fingerprint = digest(JSON.stringify(scope))
  if (preview)
    return (
      await c.db.query('insert into confirmations(action,fingerprint) values($1,$2) returning id', [
        action,
        fingerprint,
      ])
    ).rows[0].id as string
  if (!c.body.confirmation) fail(409, 'CONFIRMATION_REQUIRED')
  const result = await c.db.query(
    'delete from confirmations where id=$1 and action=$2 and fingerprint=$3 and expires_at>clock_timestamp()',
    [id.parse(c.body.confirmation), action, fingerprint],
  )
  if (!result.rowCount) fail(409, 'CONFIRMATION_EXPIRED', '目标或内容发生变化，请重新预览')
}
