import { z } from 'zod'
import { unsafeHomeText } from '../../../../packages/operations/home.ts'
import { change, type Memory, type Ref, remember } from '../../../../packages/operations/memory.ts'
import { type Context, camel, fail, project } from '../../core.ts'
import { bot } from '../access.ts'

export function human(c: Context) {
  if (c.actor.type !== 'human' || !c.admin) fail(403, 'MEMORY_ADMIN_REQUIRED')
}
export async function scope(c: Context, projectId: string, write = false, id = z.uuid().parse(c.params.botId)) {
  if (c.actor.type === 'human') human(c)
  if (write) await c.db.query('select from bots where actor_id=$1 for share', [id])
  const b = await bot(c, id, c.actor.type === 'human' ? 'manage' : 'self')
  if (b.kind !== 'ordinary' || (write && b.state === 'archived')) fail(403, 'MEMORY_UNAVAILABLE')
  await project(c, projectId)
  if (
    b.role === 'none' ||
    (await c.db.query(`select from project_roles where actor_id=$1 and project_id=$2 and role='none'`, [id, projectId]))
      .rowCount
  )
    fail(403, 'MEMORY_PROJECT_DENIED')
  // A delegated Bot token does not distinguish simultaneous Runner sessions.
  // Direct memory calls must fail closed if an active session has another scope.
  if (
    c.actor.type === 'bot' &&
    c.params.botId &&
    (
      await c.db.query(
        `select from runs r join issues i on i.id=r.issue_id
    where r.actor_id=principal() and r.status in ('running','suspended') and r.lease_until>clock_timestamp() and i.project_id<>$1 limit 1`,
        [projectId],
      )
    ).rowCount
  )
    fail(403, 'MEMORY_RUN_SCOPE')
  return id
}

export const current = `(expires_at is null or expires_at>clock_timestamp())`
export const visible = `(bot_id<>principal() or (${current} and (state='active' or (state='candidate' and actor_id=principal()))))`
export const fields = `id,project_id,actor_id,editor_id,issue_id,content,tags,kind,state,pinned,visibility,version,created_at,updated_at,expires_at,evidence,not ${current} as expired`
export async function read(c: Context, botId: string, projectId: string, id: string, lock = false) {
  const row = (
    await c.db.query(
      `select ${fields} from bot_memories where bot_id=$1 and project_id=$2 and id=$3 and ${visible} ${lock ? 'for update' : ''}`,
      [botId, projectId, id],
    )
  ).rows[0]
  if (!row) fail(404, 'MEMORY_NOT_FOUND')
  return camel<Memory>(row)
}

function sanitize(value: string) {
  if (
    unsafeHomeText(value) ||
    /<(?:think|thinking|analysis)>|chain.of.thought|私有推理|思维链|(?:^|\n)(?:assistant|system|user):/i.test(value)
  )
    fail(422, 'MEMORY_SENSITIVE')
}
async function source(c: Context, projectId: string, id: string) {
  const issue = await c.issue(id)
  if (issue.projectId !== projectId) fail(404, 'ISSUE_NOT_FOUND')
  return issue
}
async function save(c: Context, botId: string, projectId: string, ref: Ref, action: string, visibility: string) {
  await c.db.query(
    `insert into bot_memory_history(bot_id,id,version,content,expires_at,editor_id,updated_at,action)
    select bot_id,id,version,content,expires_at,editor_id,updated_at,$3 from bot_memories where bot_id=$1 and id=$2`,
    [botId, ref.id, action],
  )
  await c.event('memory.' + action, null, { projectId, botId, ...(visibility === 'bot' ? ref : {}) })
  return ref
}
export async function create(c: Context) {
  const { projectId, visibility, kind, tags, content, issueId, expiresAt } = remember.parse(c.body)
  const botId = await scope(c, projectId, true)
  if (visibility === 'private') human(c)
  if (issueId) await source(c, projectId, issueId)
  for (const text of [content, ...tags]) sanitize(text)
  const { rows } = await c.db.query<Ref>(
    `insert into bot_memories(bot_id,project_id,visibility,kind,tags,content,issue_id,expires_at)
    values($1,$2,$3,$4,$5,$6,$7,$8) returning id,version`,
    [botId, projectId, visibility, kind, tags, content, issueId, expiresAt],
  )
  return save(c, botId, projectId, rows[0]!, 'add', visibility)
}

export async function edit(c: Context) {
  const { projectId, version, action, content, expiresAt, restoreVersion, issueId } = change.parse(c.body)
  if (
    (action !== 'correct' && (content !== undefined || expiresAt !== undefined)) ||
    (action === 'restore') !== (restoreVersion !== undefined) ||
    (action === 'verify') !== (issueId !== undefined)
  )
    fail(422, 'MEMORY_ACTION_FIELDS')
  const botId = await scope(c, projectId, true)
  const id = z.uuid().parse(c.params.memoryId)
  const m = await read(c, botId, projectId, id, true)
  if (
    c.actor.type !== 'human' &&
    !(m.actorId === c.actor.id && m.state === 'candidate' && ['correct', 'forget'].includes(action))
  )
    human(c)
  if (m.version !== version) fail(409, 'MEMORY_VERSION_CONFLICT')
  if (action === 'erase') {
    await c.db.query('insert into bot_memory_erasures(bot_id,id) values($1,$2)', [botId, id])
    await c.event('memory.erase', null, { projectId, botId })
    return { id, version, erased: true }
  }
  if (m.state === 'forgotten') fail(409, 'MEMORY_FORGOTTEN')
  switch (action) {
    case 'verify': {
      if (m.kind !== 'method' || m.state !== 'active' || m.expired || !issueId) fail(409, 'METHOD_REQUIRED')
      const issue = await source(c, projectId, issueId)
      if (m.evidence.includes(issue.id)) fail(409, 'DUPLICATE_EVIDENCE')
      m.evidence.push(issue.id)
      break
    }
    case 'restore': {
      const row = (
        await c.db.query('select content,expires_at from bot_memory_history where bot_id=$1 and id=$2 and version=$3', [
          botId,
          id,
          restoreVersion,
        ])
      ).rows[0]
      if (!row) fail(404, 'MEMORY_VERSION_NOT_FOUND')
      m.content = row.content
      m.expiresAt = row.expires_at
      m.state = 'candidate'
      break
    }
    case 'correct':
      if (!content) fail(422, 'MEMORY_CONTENT_REQUIRED')
      sanitize(content)
      m.content = content
      if (expiresAt !== undefined) m.expiresAt = expiresAt
      m.state = 'candidate'
      break
    case 'pin':
    case 'unpin':
      if (m.state !== 'active' || m.expired) fail(409, 'MEMORY_INACTIVE')
      m.pinned = action === 'pin'
      break
    case 'confirm':
      if (m.expired || !['candidate', 'disputed'].includes(m.state)) fail(409, 'MEMORY_INACTIVE')
      m.state = 'active'
      break
    case 'dispute':
      m.state = 'disputed'
      break
    case 'stale':
      m.state = 'stale'
      break
    case 'forget':
      m.state = 'forgotten'
      break
    case 'archive':
      m.state = 'archived'
      break
  }
  if (m.state !== 'active') {
    m.evidence = []
    m.pinned = false
  }
  await c.db.query(
    `update bot_memories set version=version+1,editor_id=principal(),updated_at=clock_timestamp(),content=$3,state=$4,pinned=$5,evidence=$6,expires_at=$7 where bot_id=$1 and id=$2`,
    [botId, id, m.content, m.state, m.pinned, m.evidence, m.expiresAt],
  )
  return save(c, botId, projectId, { id, version: version + 1 }, action, m.visibility)
}
