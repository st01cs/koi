import { randomBytes, randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { expect, it, vi } from 'vitest'
import { context, type Context, type Register } from '../../apps/api/core.ts'
import { register, tick, publish, checkRunner } from './index.ts'
import { register as execution } from '../execution/index.ts'
import { sign } from './integrations.ts'

const url = process.env.DATABASE_URL
const test = it.skipIf(!url || !['localhost', '127.0.0.1'].includes(new URL(url).hostname))
async function fixture() {
  const pool = new Pool({ connectionString: url! }),
    db = await pool.connect()
  await db.query('begin')
  const close = async () => {
    await db.query('rollback')
    db.release()
    await pool.end()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  }
  try {
    const space = (await db.query("insert into spaces(name) values('automation-test') returning *")).rows[0]
    const agentId = randomUUID(),
      adminId = randomUUID()
    await db.query(`select set_config('app.workspace_id',$1,true),set_config('app.actor_id',$2,true)`, [
      space.id,
      adminId,
    ])
    await db.query(
      `insert into members(actor_id,name,type,role) values($1,'admin','human','admin'),($2,'agent','agent','member'),($3,'system','agent','admin')`,
      [adminId, agentId, space.system_id],
    )
    const projectId = (
      await db.query(
        `insert into projects(name,key,statuses,transitions) values('automation','AUT',array['To Do','Done'],'{"To Do":["Done"]}') returning id`,
      )
    ).rows[0].id
    const actor = (id: string) =>
      context(
        db,
        {
          id,
          name: 'synthetic',
          type: id === adminId ? 'human' : 'agent',
          role: id === agentId ? 'member' : 'admin',
          status: 'active',
          capabilities: [],
        },
        { id: space.id, name: 'test', role: 'member' },
      )
    const system = actor(space.system_id),
      admin = actor(adminId),
      agent = actor(agentId)
    const routes = new Map<string, Parameters<Register>[2]>()
    for (const add of [register, execution]) add((method, path, fn) => routes.set(method + ' ' + path, fn))
    async function call<T = unknown>(c: Context, path: string, body: Context['body'] = {}, id = '') {
      await db.query(`select set_config('app.actor_id',$1,true)`, [c.actor.id])
      c.params = { id, ref: id }
      c.body = body
      return (await routes.get(path)!(c)) as T
    }
    const run = async () => {
      await db.query(`select set_config('app.actor_id',$1,true)`, [space.system_id])
      await publish(system)
      await tick(system)
    }
    return { db, close, run, admin, agent, agentId, projectId, call, space }
  } catch (error) {
    await close()
    throw error
  }
}
test('matches environment, coalesces wakes, rejects changed permissions, migration and revoked results', async () => {
  const { close, db, agentId, agent, admin, call, run, projectId } = await fixture()
  try {
    const issue = await admin.create({
      projectId,
      title: 'run',
      assigneeId: agentId,
      fields: { requiredEnvironment: ['linux'] },
    })
    const b = await call<{ id: string; bindingId: string; pairCode: string }>(admin, 'POST /runners', {
      name: 'R',
      projectId,
      agentId,
      adapter: 'codex',
    })
    const credential = randomBytes(32).toString('base64url')
    await call(agent, 'POST /bindings/:id/pair', { credential, adapter: 'codex', pairCode: b.pairCode }, b.bindingId)
    await run()
    await run()
    const poll = (environment = ['codex', 'linux']) =>
      call<{ job: { id: string } }>(agent, 'POST /bindings/:id/poll', { credential, environment }, b.bindingId)
    expect(await poll(['codex'])).toEqual({ job: null })
    await db.query(`update issues set fields='{"jira":{"automation":false}}' where id=$1`, [issue.id])
    expect(await poll()).toEqual({ job: null })
    await expect(call(admin, 'POST /dispatch', { issueId: issue.id, agentId })).rejects.toMatchObject({
      code: 'MIGRATION_PAUSED',
    })
    await db.query(`update issues set fields='{}' where id=$1`, [issue.id])
    const stale = await poll()
    await db.query(`update au_jobs set until_at=now()-interval '1 second'`)
    await run()
    const { job } = await poll()
    expect(job.id).not.toBe(stale.job.id)
    await expect(checkRunner(agent, issue.id, b.id, stale.job.id)).rejects.toMatchObject({
      code: 'STALE_DISPATCH',
    })
    expect(job.id).toBeTruthy()
    expect(await poll()).toEqual({ job: null })
    await checkRunner(agent, issue.id, b.id, job.id)
    await db.query(`insert into project_roles(project_id,actor_id,role) values($1,$2,'none')`, [projectId, agentId])
    await expect(checkRunner(agent, issue.id, b.id, job.id)).rejects.toMatchObject({ code: 'STALE_DISPATCH' })
    await expect(poll()).rejects.toMatchObject({ code: 'AUTOMATION_FORBIDDEN' })
    await db.query(`update project_roles set role='member'`)
    await call(admin, 'POST /runners/:id/stop', { reason: 'test' }, b.id)
    await expect(checkRunner(agent, issue.id, b.id, job.id)).rejects.toMatchObject({ code: 'STALE_DISPATCH' })
    expect(JSON.stringify(await call(admin, 'GET /runners'))).not.toContain(credential)
  } finally {
    await close()
  }
})
test('routes once, skips imported issues, pauses rule loops and denies revoked creators', async () => {
  const { close, db, admin, call, run, projectId } = await fixture()
  try {
    const add = (trigger: string, action: string, value: string) =>
      call(admin, 'POST /automations', { name: 'r', projectId, trigger, action, value })
    await add('issue.created', 'comment', 'once')
    await add('issue.updated', 'title', 'A')
    await add('issue.updated', 'title', 'B')
    const issue = await admin.create({ projectId, title: 'x' })
    const imported = { projectId, title: 'no', fields: { jira: { automation: false } } }
    await expect(admin.create(imported)).rejects.toMatchObject({ code: 'PROTECTED_MIGRATION_METADATA' })
    admin.migrating = true
    const historical = await admin.create(imported)
    admin.migrating = false
    await admin.event('issue.created', historical.id)
    await expect(admin.update(historical.id, { fields: {} })).rejects.toMatchObject({
      code: 'PROTECTED_MIGRATION_METADATA',
    })
    await run()
    await run()
    expect((await db.query(`select issue_id from records where kind='comment'`)).rows).toEqual([{ issue_id: issue.id }])
    await admin.update(issue.id, { title: 'changed' })
    await run()
    await run()
    await run()
    expect((await db.query(`select from au_history where error='AUTOMATION_LOOP_LIMIT'`)).rowCount).toBeGreaterThan(0)
    await admin.create({ projectId, title: 'no permission' })
    await db.query(`insert into project_roles(project_id,actor_id,role) values($1,$2,'none')`, [
      projectId,
      admin.actor.id,
    ])
    await run()
    expect((await db.query(`select from records where kind='comment'`)).rowCount).toBe(1)
  } finally {
    await close()
  }
})
test('authenticates, deduplicates, filters, retries delivery and pins Checks to the requested commit', async () => {
  const { close, db, admin, call, run, projectId, space } = await fixture()
  try {
    vi.stubEnv('AUTOMATION_SECRET', randomBytes(32).toString('hex'))
    const url = 'https://hooks.invalid/receive'
    vi.stubEnv('WEBHOOK_DESTINATIONS', JSON.stringify({ [space.id]: [url] }))
    const hook = await call<{ id: string; secret: string }>(admin, 'POST /webhooks', {
      name: 'in',
      projectId,
      direction: 'in',
    })
    const deliveryId = randomUUID(),
      timestamp = Math.floor(Date.now() / 1000),
      payload = '{"action":"test","token":"private"}'
    const body = { deliveryId, timestamp, payload, signature: sign(hook.secret, deliveryId, timestamp, payload) }
    const send = (b: typeof body) => call(admin, 'POST /webhooks/:id/receive', b, hook.id)
    await expect(send({ ...body, payload: '{}' })).rejects.toMatchObject({ code: 'BAD_SIGNATURE' })
    expect(await send(body)).toMatchObject({ duplicate: false })
    expect(await send(body)).toMatchObject({ duplicate: true })
    await call(admin, 'POST /webhooks', {
      name: 'out',
      projectId,
      direction: 'out',
      url,
      events: ['issue.created'],
    })
    const issue = await admin.create({ projectId, title: 'private' })
    const http = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
    vi.stubGlobal('fetch', http)
    await run()
    expect(http).not.toHaveBeenCalled()
    await run()
    expect(http).toHaveBeenCalledTimes(1)
    expect(http.mock.calls[0]![1].body).not.toContain('private')
    const retry = async () => {
      await db.query(`update au_deliveries set due=now()`)
      await run()
    }
    await retry()
    expect(http).toHaveBeenCalledTimes(2)
    const out = (await db.query(`select id,status from au_deliveries where status='sent'`)).rows[0]
    await call(admin, 'POST /deliveries/:id/replay', {}, out.id)
    await db.query(`update issues set fields='{"jira":{"automation":false}}' where id=$1`, [issue.id])
    await retry()
    expect(http).toHaveBeenCalledTimes(2)
    await db.query(`update issues set fields='{}' where id=$1`, [issue.id])
    await db.query(`insert into project_roles(project_id,actor_id,role) values($1,$2,'none')`, [
      projectId,
      admin.actor.id,
    ])
    await retry()
    expect(http).toHaveBeenCalledTimes(2)
    await db.query(`update project_roles set role='member'`)
    const repository = 'test/repo',
      sha = 'a'.repeat(40)
    vi.stubEnv('GITHUB_TOKEN', randomUUID())
    vi.stubEnv('GITHUB_BINDINGS', JSON.stringify({ [space.id]: { [repository]: 'GITHUB_TOKEN' } }))
    const repo = await call<{ id: string }>(admin, 'POST /github', { projectId, repository })
    for (const head_sha of ['b'.repeat(40), sha]) {
      http
        .mockResolvedValueOnce(Response.json({ head: { sha, ref: 'feature' }, state: 'closed', merged: true }))
        .mockResolvedValueOnce(
          Response.json({
            total_count: 1,
            check_runs: [{ head_sha, name: 'test', status: 'completed', conclusion: 'success' }],
          }),
        )
      const sync = call(admin, 'POST /github/:id/sync', { pr: 1, issueId: issue.id }, repo.id)
      if (head_sha !== sha) await expect(sync).rejects.toMatchObject({ code: 'INCOMPLETE_CHECKS' })
      else expect(await sync).toMatchObject({ sha, state: 'merged' })
    }
    expect((await admin.issue(issue.id)).status).toBe('To Do')
  } finally {
    await close()
  }
})
test('fences execution through the public start, heartbeat, submission and finish operations', async () => {
  const { close, db, agentId, agent, admin, call, run, projectId } = await fixture()
  try {
    const b = await call<{ id: string; bindingId: string; pairCode: string }>(admin, 'POST /runners', {
      name: 'R',
      projectId,
      agentId,
      adapter: 'claude',
    })
    const credential = randomBytes(32).toString('base64url')
    await call(agent, 'POST /bindings/:id/pair', { credential, adapter: 'claude', pairCode: b.pairCode }, b.bindingId)
    for (const stopped of [false, true]) {
      const issue = await admin.create({ projectId, title: 'run', assigneeId: agentId })
      await run()
      const { job } = await call<{ job: { id: string; runnerId: string } }>(
        agent,
        'POST /bindings/:id/poll',
        { credential, environment: ['claude'] },
        b.bindingId,
      )
      await call(agent, 'POST /issues/:ref/accept', {}, issue.id)
      const attempt = await call<{ id: string }>(
        agent,
        'POST /issues/:ref/start',
        { runnerId: job.runnerId, dispatchId: job.id },
        issue.id,
      )
      const report = (status: string) =>
        call(
          agent,
          'POST /bindings/:id/report',
          { dispatchId: job.id, runId: attempt.id, credential, status },
          b.bindingId,
        )
      await report('running')
      await call(agent, 'POST /runs/:id/heartbeat', {}, attempt.id)
      const submit = () =>
        call(agent, 'POST /runs/:id/submit', { summary: 'worktree', revision: issue.revision }, attempt.id)
      if (stopped) {
        await call(admin, 'POST /automation/control', { paused: true, projectId, reason: 'stop' })
        await expect(submit()).rejects.toMatchObject({ code: 'STALE_DISPATCH' })
        await call(admin, 'POST /automation/control', { paused: false, projectId, reason: 'resume' })
        await expect(submit()).rejects.toMatchObject({ code: 'STALE_DISPATCH' })
      } else {
        await submit()
        await call(agent, 'POST /runs/:id/finish', {}, attempt.id)
        await report('finished')
      }
    }
    expect((await db.query(`select from records where kind='submission'`)).rowCount).toBe(1)
  } finally {
    await close()
  }
})
