import { createHash } from 'node:crypto'
import { z } from 'zod'
import { type Context, type Register, fail } from '../../core.ts'
import { bot } from '../access.ts'
import {
  directives,
  homeAccess,
  homePath,
  homePush,
  homeReview,
  homeRestore,
  unsafeHomeText,
  type HomeChange,
  type HomeFile,
  type Proposal,
  type HomeResult,
} from '../../../../packages/operations/home.ts'

const fields = `v.path,v.version,v.content,encode(sha256(convert_to(v.content,'UTF8')),'hex') as digest,
  v.actor_id as "actorId",v.created_at as "createdAt",v.source,v.reason,v.proposal_id as "proposalId",p.reviewer_id as "reviewerId"`
const files = `from bot_home_versions v left join bot_home_proposals p on
  (v.workspace_id,v.bot_id,v.proposal_id)=(p.workspace_id,p.bot_id,p.id) where v.bot_id=$1`
const proposals = `select id,actor_id as "actorId",created_at as "createdAt",source,reason,changes
  from bot_home_proposals where bot_id=$1 and decision is null`

async function scope(c: Context, write = false) {
  const id = z.uuid().parse(c.params.botId)
  if (write) await c.db.query('select from bots where actor_id=$1 for share', [id])
  const b = await bot(c, id, c.actor.type === 'human' ? 'manage' : 'self')
  if (write && b.state === 'archived') fail(403, 'HOME_READ_ONLY')
  return b
}

function access(c: Context, path: string) {
  return homeAccess(path, c.actor.type === 'human' && c.admin)
}

async function latest(c: Context, id: string, paths?: string[]) {
  const { rows } = await c.db.query<HomeFile>(
    `select distinct on (v.path) ${fields} ${files}
    and ($2::text[] is null or v.path=any($2)) order by v.path,v.version desc`,
    [id, paths ?? null],
  )
  return rows.filter((f) => access(c, f.path) !== 'denied')
}

function validate(c: Context, changes: HomeChange[], reason: string) {
  if (unsafeHomeText(reason)) fail(422, 'HOME_SECRET_FORBIDDEN')
  const paths = new Set<string>()
  for (const { path, content } of changes) {
    const policy = access(c, path)
    if (policy === 'denied' || policy === 'index') fail(403, 'HOME_PATH_DENIED')
    if (paths.has(path)) fail(422, 'HOME_DUPLICATE_PATH')
    paths.add(path)
    if ((path === 'SOUL.md' || path === 'AGENTS.md') && !content?.trim()) fail(422, 'HOME_REQUIRED_FILE')
    if (unsafeHomeText(path) || unsafeHomeText(content ?? '')) fail(422, 'HOME_SECRET_FORBIDDEN')
  }
}

function conflict(path: string, version?: number): never {
  fail(409, 'HOME_VERSION_CONFLICT', 'Pull the current file, compare and resubmit', {
    path,
    version,
    next: 'home pull',
  })
}

async function compare(c: Context, id: string, changes: HomeChange[]) {
  const current = await latest(
    c,
    id,
    changes.map((f) => f.path),
  )
  return changes.map(({ path, baseVersion, content }) => {
    const file = current.find((f) => f.path === path)
    const version = file?.version ?? 0
    return {
      path,
      baseVersion,
      version,
      conflict: version !== baseVersion,
      digest: file?.digest ?? null,
      nextDigest: content === null ? null : createHash('sha256').update(content).digest('hex'),
    }
  })
}

type Submission = Pick<Proposal, 'actorId' | 'changes' | 'reason'> & { source: 'edit' | 'restore' | 'clone' }
async function submit(c: Context, id: string, input: Submission, proposalId?: string): Promise<HomeResult> {
  const { actorId, changes, reason, source } = input
  validate(c, changes, reason)
  for (const file of changes) {
    if (!file.path.startsWith('agents/')) continue
    const agentId = file.path.split('/')[1]
    if (
      !(
        await c.db.query("select from agent_placements where bot_id=$1 and agent_id=$2 and state<>'detached'", [
          id,
          agentId,
        ])
      ).rowCount
    )
      fail(404, 'AGENT_NOT_FOUND')
  }
  for (const f of await compare(c, id, changes)) {
    if (f.conflict) conflict(f.path, f.version)
    if (f.nextDigest === null && f.digest === null) fail(404, 'HOME_FILE_NOT_FOUND')
  }
  if (!proposalId && source !== 'clone' && changes.some((f) => access(c, f.path) === 'approval')) {
    const { rows } = await c.db.query<{ id: string }>(
      `insert into bot_home_proposals(bot_id,source,reason,changes)
      values ($1,$2,$3,$4) returning id`,
      [id, source, reason, JSON.stringify(changes)],
    )
    const pending = rows[0]!.id
    await c.event('home.proposed', null, { botId: id, proposalId: pending })
    return { status: 'pending', proposalId: pending }
  }
  const versions = []
  // The unique version key arbitrates concurrent writers. Always acquire keys in path order.
  for (const { path, baseVersion, content } of changes.toSorted((a, b) => (a.path < b.path ? -1 : 1))) {
    const version = baseVersion + 1
    const result = await c.db.query(
      `insert into bot_home_versions(bot_id,path,version,content,actor_id,source,reason,proposal_id)
      values($1,$2,$3,$4,$5,$6,$7,$8) on conflict do nothing`,
      [id, path, version, content, actorId, source, reason, proposalId],
    )
    if (!result.rowCount) conflict(path)
    versions.push({ path, version })
  }
  await c.event('home.applied', null, { botId: id, proposalId, source, count: versions.length })
  return { status: 'applied', versions }
}

export async function cloneHome(c: Context, original: string, id: string) {
  await bot(c, original, 'manage')
  await bot(c, id, 'manage')
  const changes = (await latest(c, original, directives))
    .filter((f) => f.content !== null)
    .map(({ path, content }) => ({ path, content, baseVersion: path === 'SOUL.md' || path === 'AGENTS.md' ? 1 : 0 }))
  if (changes.length) await submit(c, id, { actorId: c.actor.id, source: 'clone', reason: 'Bot Home', changes })
}

async function review(c: Context): Promise<HomeResult> {
  const { id, maintainerIds, state } = await scope(c, true)
  if (c.actor.type !== 'human') fail(403, 'HOME_REVIEW_DENIED')
  const { proposalId, decision } = homeReview.parse(c.body)
  const proposal = (await c.db.query<Proposal>(`${proposals} and id=$2 for update`, [id, proposalId])).rows[0]
  if (!proposal) fail(409, 'HOME_PROPOSAL_CLOSED')
  const { actorId, changes, reason } = proposal
  validate(c, changes, reason)
  if (decision === 'approve') {
    const author = (
      await c.db.query(
        `select type,role from members where actor_id=$1 and status='active' and role in ('member','admin')`,
        [actorId],
      )
    ).rows[0]
    if (
      !author ||
      (author.type === 'bot'
        ? actorId !== id || state !== 'active'
        : author.role !== 'admin' && !maintainerIds.includes(actorId)) ||
      changes.some((f) => homeAccess(f.path, author.type === 'human' && author.role === 'admin') === 'denied')
    )
      fail(403, 'HOME_AUTHOR_INACTIVE')
  }
  await c.db.query(
    `update bot_home_proposals set decision=$3,reviewed_at=now(),reviewer_id=principal() where bot_id=$1 and id=$2`,
    [id, proposalId, decision],
  )
  if (decision === 'approve') return submit(c, id, proposal, proposalId)
  await c.event('home.rejected', null, { botId: id, proposalId })
  return { status: 'rejected' }
}

export function register(add: Register) {
  const root = '/bots/:botId/home'
  add('GET', root, async (c) => {
    const { id } = await scope(c)
    const items = await latest(c, id)
    const { rows } = await c.db.query<Proposal>(`${proposals} order by id`, [id])
    return { items, proposals: rows.filter((p) => p.changes.every((f) => access(c, f.path) !== 'denied')) }
  })
  add('GET', root + '/status', async (c) => {
    const { id } = await scope(c)
    return { items: (await latest(c, id)).map(({ path, version, digest }) => ({ path, version, digest })) }
  })
  add('GET', root + '/history', async (c) => {
    const { id } = await scope(c)
    const path = homePath.parse(c.query.path)
    if (access(c, path) === 'denied') fail(403, 'HOME_PATH_DENIED')
    const { rows: items } = await c.db.query<HomeFile>(
      `select ${fields} ${files} and v.path=$2 order by v.version desc`,
      [id, path],
    )
    return { items }
  })
  add('POST', root + '/diff', async (c) => {
    const { id } = await scope(c)
    const { changes, reason } = homePush.parse(c.body)
    validate(c, changes, reason)
    return { items: await compare(c, id, changes) }
  })
  add('POST', root + '/push', async (c) => {
    const { id } = await scope(c, true)
    return submit(c, id, { ...homePush.parse(c.body), source: 'edit', actorId: c.actor.id })
  })
  add('POST', root + '/review', review)
  add('POST', root + '/restore', async (c) => {
    const { id } = await scope(c, true)
    const { path, baseVersion, version, reason } = homeRestore.parse(c.body)
    if (access(c, path) === 'denied') fail(403, 'HOME_PATH_DENIED')
    const file = (
      await c.db.query<HomeFile>(`select ${fields} ${files} and v.path=$2 and v.version=$3`, [id, path, version])
    ).rows[0]
    if (file?.content == null) fail(404, 'HOME_FILE_NOT_FOUND')
    return submit(c, id, {
      changes: [{ path, baseVersion, content: file.content }],
      reason,
      source: 'restore',
      actorId: c.actor.id,
    })
  })
}
