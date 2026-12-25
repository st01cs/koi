import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { context, type Context, type Json } from '../../apps/api/core.ts'
import { register as registerRoutes } from '../../apps/api/routes.ts'
import type { Actor, Issue, Run, RecordItem } from '../../packages/contracts/index.ts'
import { register, tick } from './index.ts'

const database = process.env.DATABASE_URL
const local = database && ['localhost', '127.0.0.1'].includes(new URL(database).hostname)
const handlers = new Map<string, (c: Context) => Promise<unknown>>()
registerRoutes((method, path, fn) => handlers.set(`${method} ${path}`, fn))
register((method, path, fn) => handlers.set(`${method} ${path}`, fn))
const alice = randomUUID(),
  bob = randomUUID(),
  admin = randomUUID(),
  none = randomUUID(),
  viewer = randomUUID(),
  system = randomUUID()
const workspace = randomUUID(),
  other = randomUUID(),
  projectId = randomUUID()
const pool = new Pool({ connectionString: database })
async function tx<T>(actor: string, fn: (c: Context) => Promise<T>, space = workspace) {
  const db = await pool.connect()
  try {
    await db.query('begin')
    await db.query(`select set_config('app.workspace_id',$1,true),set_config('app.actor_id',$2,true)`, [space, actor])
    const who = (
      await db.query<Actor>('select actor_id as id,name,type,status,capabilities,role from members where actor_id=$1', [
        actor,
      ])
    ).rows[0]
    if (!who) throw Error('Missing fixture actor')
    const result = await fn(context(db, who, { id: space, name: 'Execution test', role: who.role }))
    await db.query('commit')
    return result
  } catch (e) {
    await db.query('rollback')
    throw e
  } finally {
    db.release()
  }
}
function call<T = Run>(
  actor: string,
  path: string,
  ref = '',
  body: Json = {},
  query: Record<string, string> = {},
  space = workspace,
) {
  return tx(
    actor,
    async (c) => {
      const method = path.startsWith('GET ') ? path : `POST ${path}`
      const handler = handlers.get(method)
      if (!handler) throw Error(method)
      c.params = { id: ref, ref }
      c.body = body
      c.query = query
      return (await handler(c)) as T
    },
    space,
  )
}
const create = (input: Json = {}) => tx(admin, (c) => c.create({ projectId, title: 'Test issue', ...input }))
const start = (id: string, actor: string = alice) => call(actor, '/issues/:ref/start', id, { claim: true })
const issue = (id: string) => tx(admin, (c) => c.issue(id))
const expire = (id: string) =>
  tx(admin, (c) => c.db.query(`update runs set lease_until=clock_timestamp()-interval '1 second' where id=$1`, [id]))
const rejected = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code })

describe.skipIf(!local)('execution on isolated PostgreSQL', () => {
  beforeAll(async () => {
    const db = await pool.connect()
    try {
      await db.query('begin')
      for (const id of [workspace, other]) {
        await db.query(`insert into spaces(id,name,system_id) values($1,'Execution test',$2)`, [id, system])
        await db.query(`select set_config('app.workspace_id',$1,true),set_config('app.actor_id',$2,true)`, [id, admin])
        for (const [actor, role] of [
          [alice, 'member'],
          [bob, 'member'],
          [none, 'none'],
          [viewer, 'viewer'],
          [admin, 'admin'],
          [system, 'admin'],
        ]) {
          await db.query(
            `insert into members(actor_id,name,type,role,capacity,capabilities) values($1,'Test','agent',$2,50,'{sql}')`,
            [actor, role],
          )
        }
      }
      await db.query('commit')
    } catch (e) {
      await db.query('rollback')
      throw e
    } finally {
      db.release()
    }
    await tx(admin, (c) =>
      c.db.query(
        `insert into projects(id,key,name,statuses,transitions) values ($1,'EX','Test','{"To Do","Done"}','{"To Do":["Done"]}')`,
        [projectId],
      ),
    )
  })
  afterAll(() => pool.end())
  it('filters discovery by capability and role and requires a reason to decline', async () => {
    const task = await create({ fields: { requiredCapabilities: ['sql'] } })
    const impossible = await create({ fields: { requiredCapabilities: ['other'] } })
    const work = await call<{ items: Issue[] }>(alice, 'GET /work/next')
    expect(work.items.map((i) => i.id)).toContain(task.id)
    expect(work.items.map((i) => i.id)).not.toContain(impossible.id)
    expect(await call(viewer, 'GET /brief')).toMatchObject({ items: [] })
    await rejected(call(none, 'GET /brief'), 'MEMBER_INELIGIBLE')
    expect((await issue(task.id)).assigneeId).toBeNull()
    await rejected(call(alice, '/issues/:ref/claim', impossible.id), 'CAPABILITY_REQUIRED')
    const assigned = await create({ assigneeId: alice })
    await rejected(call(alice, '/issues/:ref/decline', assigned.id), 'REASON_REQUIRED')
    expect(await call(alice, '/issues/:ref/decline', assigned.id, { reason: 'busy' })).toMatchObject({
      assignment: 'unassigned',
    })
  })
  it('serializes competing claims and starts without advancing workflow', async () => {
    const task = await create()
    const claims = await Promise.allSettled([alice, bob].map((a) => call(a, '/issues/:ref/claim', task.id)))
    expect(claims.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
    expect(claims.find((x) => x.status === 'rejected')).toMatchObject({
      reason: { code: 'ALREADY_ASSIGNED' },
    })
    const owner = (await issue(task.id)).assigneeId
    if (!owner) throw Error('No claim succeeded')
    const starts = await Promise.allSettled([start(task.id, owner), start(task.id, owner)])
    expect(starts.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
    expect(starts.find((x) => x.status === 'rejected')).toMatchObject({ reason: { code: 'RUN_ACTIVE' } })
    expect((await issue(task.id)).status).toBe('To Do')
  })
  it('does not renew expired leases or accept late submissions before or after recovery', async () => {
    const task = await create(),
      run = await start(task.id)
    await call(alice, '/runs/:id/heartbeat', run.id)
    await rejected(call(bob, '/runs/:id/heartbeat', run.id), 'NOT_EXECUTOR')
    await expire(run.id)
    await rejected(call(alice, '/runs/:id/heartbeat', run.id), 'LEASE_EXPIRED')
    await rejected(call(alice, '/runs/:id/submit', run.id, { summary: 'late' }), 'LEASE_EXPIRED')
    await tx(system, tick)
    await tx(system, tick)
    expect((await issue(task.id)).assigneeId).toBe(alice)
    expect((await call(alice, 'GET /runs/:id', run.id)).status).toBe('lost')
    const next = await start(task.id)
    await rejected(call(alice, '/runs/:id/finish', run.id), 'STALE_RUN')
    await rejected(call(alice, '/runs/:id/submit', run.id, { summary: 'late' }), 'STALE_RUN')
    expect((await call(alice, '/runs/:id/finish', next.id)).status).toBe('succeeded')
  })
  it('keeps tenant, project and run restrictions in force', async () => {
    const task = await create(),
      run = await call(admin, '/issues/:ref/start', task.id, { claim: true, scope: 'read' })
    await rejected(call(admin, '/runs/:id/checkpoint', run.id, { summary: 'x' }), 'RUN_READ_ONLY')
    await rejected(call(admin, 'GET /runs/:id', run.id, {}, {}, other), 'RUN_NOT_FOUND')
    await rejected(call(admin, 'GET /issues/:ref/context', task.id, {}, {}, other), 'ISSUE_NOT_FOUND')
    await tx(admin, (c) =>
      c.db.query(`insert into project_roles(project_id,actor_id,role) values($1,$2,'none')`, [projectId, viewer]),
    )
    await rejected(call(viewer, 'GET /issues/:ref/context', task.id), 'ISSUE_NOT_FOUND')
    await rejected(call(viewer, 'GET /runs/:id', run.id), 'RUN_NOT_FOUND')
    await call(admin, '/runs/:id/cancel', run.id)
  })
  it('preserves independent blockers, resumes work, transfers ownership only on acceptance', async () => {
    const task = await create(),
      run = await start(task.id)
    await call(alice, '/runs/:id/checkpoint', run.id, { summary: 'part 1' })
    await call(alice, '/runs/:id/memory', run.id, { summary: 'remember' })
    const blocker = await call(alice, '/issues/:ref/blockers', task.id, { reason: 'wait' })
    const decision = await call(alice, '/issues/:ref/decisions', task.id, { question: 'go?', toId: bob })
    await call(alice, '/runs/:id/suspend', run.id)
    await rejected(call(alice, '/records/:id/resolve', decision.id, { answer: 'yes' }), 'NOT_RECIPIENT')
    await call(bob, '/records/:id/resolve', decision.id, { answer: 'yes' })
    await rejected(call(alice, '/runs/:id/resume', run.id), 'NOT_READY')
    await call(alice, '/records/:id/resolve', blocker.id)
    await call(alice, '/runs/:id/resume', run.id)
    for (const accept of [false, true]) {
      const taskRecord = await call(alice, '/issues/:ref/handoffs', task.id, {
        toId: bob,
        summary: 'continue',
      })
      await call(bob, '/records/:id/resolve', taskRecord.id, { accept })
      expect((await issue(task.id)).assigneeId).toBe(accept ? bob : alice)
    }
    await rejected(call(alice, '/runs/:id/finish', run.id), 'STALE_RUN')
    await start(task.id, bob)
    const history = await call<{ records: RecordItem[] }>(bob, 'GET /issues/:ref/context', task.id)
    expect(history.records.map((x) => x.data.summary)).toEqual(expect.arrayContaining(['remember', 'part 1']))
    expect(await call(bob, 'GET /issues/:ref/context', task.id, {}, { budget: '1' })).toMatchObject({
      records: [],
      next: { offset: 0 },
    })
  })
  it('limits concurrent starts across issues, and rolls back claim on failure', async () => {
    const [a, b] = await Promise.all([create(), create()])
    const actor = randomUUID()
    await tx(admin, (c) =>
      c.db.query(`insert into members(actor_id,name,type,role,capacity) values($1,'One','agent','member',1)`, [actor]),
    )
    const attempts = await Promise.allSettled([start(a.id, actor), start(b.id, actor)])
    expect(attempts.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
    expect(attempts.find((x) => x.status === 'rejected')).toMatchObject({ reason: { code: 'AT_CAPACITY' } })
    expect(await call(actor, 'GET /work/next')).toMatchObject({ active: 1, items: [] })
    const states = await Promise.all([issue(a.id), issue(b.id)])
    expect(states.map((t) => t.assigneeId)).toEqual(expect.arrayContaining([actor, null]))
    await tx(admin, (c) => c.db.query(`update members set status='suspended' where actor_id=$1`, [actor]))
    await rejected(call(actor, 'GET /runs'), 'MEMBER_INELIGIBLE')
    const blocked = await create({ blockedBy: [a.id] })
    await call(bob, '/issues/:ref/claim', blocked.id)
    await rejected(start(blocked.id, bob), 'NOT_READY')
  })
  it('projects submission visuals for reviewers after review without embedding them in record data', async () => {
    const task = await create()
    const run = await start(task.id)
    const content = { blocks: [{ type: 'visual', summary: 'Two tasks', source: 'root = Metric("Tasks", 2)' }] }
    const submit = (content: unknown) =>
      call<RecordItem>(alice, '/runs/:id/submit', run.id, { summary: 'ready', reviewerId: bob, content })
    await rejected(submit({ blocks: [] }), 'INVALID_CONTENT')
    const record = await submit(content)
    expect(record.data).not.toHaveProperty('content')
    expect(record.data.version).toBe(1)
    await call(bob, '/submissions/:id/review', record.id, { decision: 'approve' })
    expect(await call(bob, 'GET /records', '', {}, { issueId: task.id, kind: 'submission' })).toMatchObject({
      items: [{ id: record.id, data: { summary: 'ready', content } }],
    })
    expect(await call(bob, 'GET /records/:id/content', record.id)).toMatchObject(content)
    expect(await call(bob, 'GET /records/:id/content', record.id, {}, { revision: '1' })).toMatchObject(content)
  })

  it('requires acknowledgement of changed requirements and independent review per submission', async () => {
    const task = await create({ criteria: ['first', 'second'] }),
      run = await start(task.id)
    const submit = (revision?: number) =>
      call<RecordItem>(alice, '/runs/:id/submit', run.id, {
        summary: 'ready',
        artifacts: ['report'],
        revision,
        reviewerId: bob,
      })
    const updated = await tx(admin, (c) => c.update(task.id, { description: 'New requirement' }))
    await rejected(submit(), 'REVISION_CHANGED')
    const one = await submit(updated.revision)
    await rejected(call(alice, '/submissions/:id/review', one.id, { decision: 'approve' }), 'SELF_REVIEW')
    await call(bob, '/submissions/:id/review', one.id, {
      decision: 'changes',
      verification: [{ index: 0, result: 'failed' }],
    })
    const two = await submit(updated.revision)
    expect(two.data).toMatchObject({ version: 2, verified: false, status: 'open', previousId: one.id })
    await rejected(call(bob, '/submissions/:id/review', one.id, { decision: 'approve' }), 'STALE_SUBMISSION')
    const verify = () =>
      call(bob, '/submissions/:id/verify', two.id, { index: 1, result: 'waived', reason: 'exception' })
    await rejected(verify(), 'WAIVER_FORBIDDEN')
    const approval = await call(bob, '/issues/:ref/approvals', task.id, {
      permission: 'waive',
      reason: 'exception',
      minutes: 1,
      toId: admin,
    })
    await rejected(call(bob, '/records/:id/resolve', approval.id, { accept: true }), 'NOT_RECIPIENT')
    await call(admin, '/records/:id/resolve', approval.id, { accept: true })
    expect(await verify()).toMatchObject({ data: { grantId: approval.id } })
    await call(admin, '/records/:id/revoke', approval.id)
    await rejected(verify(), 'WAIVER_FORBIDDEN')
    const expiring = await call(bob, '/issues/:ref/approvals', task.id, {
      permission: 'waive',
      reason: 'exception',
    })
    await call(admin, '/records/:id/resolve', expiring.id, { accept: true })
    await tx(admin, (c) =>
      c.db.query(
        `update records set data=data||jsonb_build_object('expiresAt',clock_timestamp()-interval '1 second') where id=$1`,
        [expiring.id],
      ),
    )
    await rejected(verify(), 'WAIVER_FORBIDDEN')
    const blocker = await call(alice, '/issues/:ref/blockers', task.id, { reason: 'waiting' })
    const acceptance = await call<RecordItem>(bob, '/submissions/:id/review', two.id, {
      decision: 'approve',
      verification: [0, 1].map((index) => ({ index, result: 'passed' })),
    })
    expect(acceptance.data).toMatchObject({ verified: true })
    const done = () => tx(admin, (c) => c.update(task.id, { status: 'Done' }))
    await rejected(done(), 'BLOCKED')
    await call(alice, '/records/:id/resolve', blocker.id)
    expect((await done()).status).toBe('Done')
    const history = await call<{ records: RecordItem[] }>(bob, 'GET /issues/:ref/context', task.id)
    expect(
      history.records
        .filter((r) => r.kind === 'verification' && r.data.result === 'passed')
        .map((r) => r.data.evidence),
    ).toEqual([['report'], ['report']])
    expect(history.records.filter((r) => r.kind === 'review')).toHaveLength(2)
  })
  it('resumes context with authorized documents only and hides denied dependencies', async () => {
    const reader = randomUUID()
    const secret = await tx(admin, async (c) => {
      await c.db.query(`insert into members(actor_id,name,type,role) values($1,'Reader','human','member')`, [reader])
      const privateId = randomUUID()
      await c.db.query(
        `insert into projects(id,key,name,statuses,transitions) values ($1,'PRIV','Private','{"To Do"}','{}')`,
        [privateId],
      )
      const hidden = await c.create({ projectId: privateId, title: 'Private test' })
      await c.db.query(`insert into project_roles(project_id,actor_id,role) values($1,$2,'none')`, [privateId, reader])
      await c.record('doc', { title: 'Restricted' }, null, privateId)
      await c.record('doc', { title: 'Spec' }, null, projectId)
      return hidden
    })
    const task = await create({ blockedBy: [secret.id] })
    await tx(admin, (c) => c.record('memory', { summary: 'Not shared' }, task.id))
    const path = 'GET /issues/:ref/context'
    const brief = await call<{ next: { budget: number; offset: number } }>(reader, path, task.id, {}, { budget: '5' })
    const page = await call<{ issue: Issue; records: RecordItem[] }>(
      reader,
      path,
      task.id,
      {},
      { budget: String(brief.next.budget), offset: String(brief.next.offset) },
    )
    expect(page.issue.blockedBy).toEqual([])
    expect(page.issue.ready).toBe(false)
    expect(page.records.map((r) => r.data.title)).toEqual(['Spec'])
    expect(JSON.stringify(page)).not.toContain(secret.id)
    await rejected(call(reader, path, secret.id), 'ISSUE_NOT_FOUND')
  })
  it('fences direct replacement and stale review after resubmission', async () => {
    const task = await create(),
      run = await start(task.id)
    await expire(run.id)
    const current = await start(task.id)
    await rejected(call(alice, '/runs/:id/heartbeat', run.id), 'STALE_RUN')
    const one = await call(alice, '/runs/:id/submit', current.id, { summary: 'v1' })
    await call(bob, '/submissions/:id/review', one.id, { decision: 'approve' })
    await call(alice, '/runs/:id/submit', current.id, { summary: 'v2' })
    await rejected(
      tx(admin, (c) => c.update(task.id, { status: 'Done' })),
      'REVIEW_REQUIRED',
    )
    await rejected(call(bob, '/submissions/:id/verify', one.id, { index: 0, result: 'passed' }), 'STALE_SUBMISSION')
    await call(admin, '/runs/:id/cancel', current.id, { reason: 'stop' })
    await rejected(call(alice, '/runs/:id/submit', current.id, { summary: 'late' }), 'STALE_RUN')
  })
})
