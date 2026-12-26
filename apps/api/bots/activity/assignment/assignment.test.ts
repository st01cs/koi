import { randomUUID } from 'node:crypto'
import { expect, onTestFinished } from 'vitest'
import { register as execution } from '../../../../../modules/execution/index.ts'
import type { RecordItem } from '../../../../../packages/contracts/index.ts'
import type { Context } from '../../../core.ts'
import { tenant } from '../../../session.ts'
import { lease, register } from '../../dispatch/index.ts'
import { fixture, scenario } from '../../routing/automatic.fixture.ts'
import { device } from '../../routing/index.ts'
import { tick } from '../index.ts'
import { assignmentStatus, savePolicy } from './policy.ts'

async function setup() {
  const { c, db, place, close, issue: seed } = await fixture()
  try {
    const botId = c.actor.id,
      space = c.workspace.id,
      projectId = seed.projectId
    const serviceId = randomUUID(),
      adminId = randomUUID()
    const route = await place(1)
    const { bindingId, credential, runnerId: runner } = route
    await db.query(
      `insert into members(actor_id,name,type,role) values($1,'Service','bot','member'),($2,'Owner','human','admin')`,
      [serviceId, adminId],
    )
    await db.query(`insert into bots(actor_id,state,kind) values($1,'active','automation')`, [serviceId])
    const admin = () => tenant(db, { id: adminId, name: '' }, space)
    const assign = async () => (await admin()).create({ projectId, title: 'Task', assigneeId: botId })
    const policy = async (assignmentMode: string, includePending = false) => {
      const actor = await admin()
      actor.body = { projectId, level: 2, assignmentMode, includePending }
      await savePolicy(actor, botId)
    }
    const step = async () => {
      const service = await tenant(db, { id: serviceId, name: '' }, space)
      await db.query('update activity_wakes set due_at=now(),retry_at=null')
      await tick(service)
      expect((await db.query('select principal()')).rows[0].principal).toBe(serviceId)
    }
    const status = async (ref: string) => {
      const actor = await admin()
      actor.params = { ref }
      return assignmentStatus(actor)
    }
    const pickup = async () => (await lease(db, space, runner, { bindingId, credential })).job
    const handlers = new Map<string, (c: Context) => Promise<unknown>>()
    register((verb, _, fn) => handlers.set(verb, fn))
    const dispatch = async (ref: string, verb: 'POST' | 'DELETE') => {
      const actor = await admin()
      actor.params = { ref }
      const issue = await actor.issue(ref)
      actor.body = { manual: true, acceptPending: issue.assignment === 'pending', bindingId, version: issue.version }
      return handlers.get(verb)!(actor)
    }
    return { db, close, botId, admin, assign, policy, step, status, pickup, dispatch, credential, space, route, place }
  } catch (error) {
    await close()
    throw error
  }
}

scenario(
  'a live assignment is opt-in; a paused or blocked issue waits, then accepts once without a lease',
  async () => {
    const { db, close, assign, admin, policy, step, status, pickup } = await setup()
    try {
      const old = await assign()
      await policy('accept')
      const next = await assign()
      await db.query(
        `insert into delivery_stops(scope,target_id,reason,stopped) values('workspace',tenant(),'Test',true)`,
      )
      await step()
      expect((await status(old.id)).status).toBe('idle')
      expect((await status(next.id)).reason).toBe('ACTIVITY_DENIED')
      await db.query(`update delivery_stops set stopped=false`)
      await db.query(`update issues set blocked_by=array[$1::uuid] where id=$2`, [old.id, next.id])
      await step()
      expect((await status(next.id)).reason).toBe('NOT_READY')
      await db.query(`update issues set blocked_by='{}'`)
      await step()
      await step()
      expect((await (await admin()).issue(next.id)).assignment).toBe('accepted')
      expect((await (await admin()).issue(old.id)).assignment).toBe('pending')
      expect((await pickup())?.issue.id).toBeUndefined()
      expect((await db.query(`select from events where action='activity.handled'`)).rowCount).toBe(1)
    } finally {
      await close()
    }
  },
)

scenario('policy changes fence queued leases; re-enabling does not silently replay earlier work', async () => {
  const { db, close, assign, admin, policy, step, status, pickup } = await setup()
  try {
    await policy('execute')
    const issue = await assign()
    await step()
    await step()
    expect((await status(issue.id)).status).toBe('queued')
    expect((await db.query(`select from events where action='dispatch.requested'`)).rowCount).toBe(1)
    await policy('notify')
    await policy('execute')
    await step()
    expect((await pickup())?.issue.id).toBeUndefined()
    await policy('execute', true)
    await step()
    const owner = await admin()
    await db.query(`update members set role='member' where actor_id=principal()`)
    expect((await pickup())?.issue.id).toBeUndefined()
    expect((await owner.issue(issue.id)).assignment).toBe('pending')
    await step()
    expect((await status(issue.id)).reason).toBe('ACTIVITY_DENIED')
  } finally {
    await close()
  }
})

scenario('delivery intent and withdrawal take precedence even after automatic dispatch', async () => {
  const { botId, close, assign, admin, policy, step, status, pickup, dispatch } = await setup()
  try {
    await policy('execute')
    const issue = await assign()
    await step()
    await (await admin()).record('delivery_intent', { botId, intent: 'assign' }, issue.id)
    expect((await pickup())?.issue.id).toBeUndefined()
    await step()
    expect((await status(issue.id)).reason).toBe('ASSIGN_ONLY')
    await (await admin()).record(
      'delivery_intent',
      { botId, intent: 'schedule', notBefore: new Date(Date.now() + 60000).toISOString() },
      issue.id,
    )
    await step()
    expect((await status(issue.id)).reason).toBe('TOO_EARLY')
    await (await admin()).record('delivery_intent', { botId, intent: 'start' }, issue.id)
    await step()
    await dispatch(issue.id, 'POST')
    await step()
    expect(await dispatch(issue.id, 'DELETE')).toEqual({ withdrawn: true })
    await step()
    expect((await pickup())?.issue.id).toBeUndefined()
    expect((await status(issue.id)).status).toBe('idle')
  } finally {
    await close()
  }
})

scenario('stale or withdrawn requests cannot starve the next eligible assignment on a shared binding', async () => {
  const { db, close, assign, policy, step, pickup, dispatch } = await setup()
  try {
    await policy('execute')
    const first = await assign(),
      stale = await assign(),
      last = await assign()
    await step()
    await dispatch(first.id, 'DELETE')
    await db.query(`update issues set fields='{"jira":{"automation":false}}' where id=$1`, [stale.id])
    await db.query(`update issues set fields='{}' where id=$1`, [stale.id])
    await step()
    expect((await pickup())?.issue.id).toBe(last.id)
    expect((await pickup())?.issue.id).toBeUndefined()
  } finally {
    await close()
  }
})

scenario(
  'reassignment and permission revocation fence pickup even when the recipient later regains access',
  async () => {
    const { db, close, assign, admin, botId, policy, step, pickup, status } = await setup()
    try {
      await policy('execute')
      const first = await assign(),
        second = await assign()
      await step()
      const owner = await admin()
      await owner.update(first.id, { version: first.version, assigneeId: owner.actor.id })
      expect((await status(first.id)).status).toBe('idle')
      await db.query(`insert into project_roles(project_id,actor_id,role) values($1,$2,'none')`, [
        second.projectId,
        botId,
      ])
      await db.query(`delete from project_roles where actor_id=$1`, [botId])
      await policy('execute', true)
      await step()
      expect((await status(second.id)).status).toBe('idle')
      expect((await pickup())?.issue.id).toBeUndefined()
    } finally {
      await close()
    }
  },
)

const actions = new Map<string, (c: Context) => Promise<unknown>>()
execution((verb, path, fn) => actions.set(`${verb} ${path}`, fn))

async function delivery() {
  const task = await setup()
  const { db, close, policy, assign, step, pickup, botId, space, credential, admin } = task
  onTestFinished(close)
  await db.query(`update agent_placements set daily_runs=10;
    update projects set statuses='{"To Do","In Progress","In Review"}',
      transitions='{"To Do":["In Progress"],"In Progress":["In Review"],"In Review":["In Progress"]}'`)
  await policy('execute')
  const { id } = await assign()
  await step()
  const job = await pickup()
  expect(job?.issue.assignment).toBe('accepted')
  expect(job).not.toHaveProperty('rework')
  async function post(runId: string, action: 'submit' | 'finish', body = {}) {
    const actor = await tenant(db, { id: botId, name: '' }, space)
    actor.params = { id: runId }
    actor.body = { credential, ...body }
    return actions.get(`POST /runs/:id/${action}`)!(actor)
  }
  async function changes(summary = 'Draft', comment = 'Add a test', artifacts = ['patch']) {
    const submission = (await post(job!.run.id, 'submit', {
      summary,
      artifacts,
      evidence: ['test log'],
      limitations: 'Local only',
    })) as RecordItem
    const reviewer = await admin()
    reviewer.params = { id: submission.id }
    reviewer.body = { decision: 'changes', comment }
    const review = (await actions.get('POST /submissions/:id/review')!(reviewer)) as RecordItem
    return { submissionId: submission.id, reviewId: review.id }
  }
  return { ...task, id, runId: job!.run.id, changes, finish: (runId = job!.run.id) => post(runId, 'finish') }
}

const digest = 'a'.repeat(64)
const diff = `diff:${'b'.repeat(64)}`
const codeArtifacts = [diff, `protected:${digest}`]

async function returnedDelivery() {
  const task = await delivery()
  const { db, space, route, changes, finish } = task
  const { runnerId, credential, agentId, bindingId } = route
  const ids = await changes('Code', 'Keep the previous change', codeArtifacts)
  await finish()
  async function report(capabilities: { supportsRework?: boolean; supportsExactRestore?: boolean }) {
    await device(db, space, runnerId, 'report', {
      credential,
      accepting: true,
      isolated: true,
      engines: ['codex'],
      modes: ['scratch'],
      profiles: [{ key: 'local', fingerprint: 'v1', status: 'ready', name: 'Test', engine: 'codex', auth: 'local' }],
      approved: [bindingId],
      approvedAgents: [agentId],
      backgroundAgents: [agentId],
      tools: [],
      slots: 1,
      os: 'darwin',
      arch: 'arm64',
      ...capabilities,
    })
  }
  return { ...task, ids, report }
}

scenario('AC-SD-05 protected rework waits for explicit exact restore and pins the reviewed run', async () => {
  const { id, db, botId, space, runId, ids, step, status, pickup, report, dispatch, place } = await returnedDelivery()
  await report({ supportsExactRestore: true })
  await step()
  expect((await status(id)).reason).toBe('REWORK_UNSUPPORTED')
  await report({ supportsRework: true })
  await step()
  expect((await status(id)).reason).toBe('EXACT_RESTORE_UNSUPPORTED')
  await expect(dispatch(id, 'POST')).rejects.toMatchObject({ code: 'EXACT_RESTORE_UNSUPPORTED' })
  expect(await pickup()).toBeNull()
  await report({ supportsRework: true, supportsExactRestore: false })
  await step()
  expect((await status(id)).reason).toBe('EXACT_RESTORE_UNSUPPORTED')
  // A higher-priority Runner can restore its own copies but has no grant to this one.
  await tenant(db, { id: botId, name: '' }, space)
  const other = await place(10)
  await db.query(`update routing_devices set report=report||'{"supportsExactRestore":true}' where id=$1`, [
    other.runnerId,
  ])
  await report({ supportsRework: true, supportsExactRestore: true })
  await step()
  expect((await status(id)).status).toBe('queued')
  expect((await pickup())?.rework).toMatchObject({
    ...ids,
    version: 1,
    artifacts: codeArtifacts,
    source: { runId, digest },
  })
  expect(await pickup()).toBeNull()
})

scenario('AC-SD-06 a capability downgrade skips protected jobs without starving ordinary work', async () => {
  const { id, dispatch, report, pickup, assign, finish } = await returnedDelivery()
  await report({ supportsRework: true, supportsExactRestore: true })
  await dispatch(id, 'POST')
  await report({ supportsRework: true })
  expect(await pickup()).toBeNull()
  await report({})
  const next = await assign()
  await dispatch(next.id, 'POST')
  const ordinary = await pickup()
  expect(ordinary?.issue.id).toBe(next.id)
  await finish(ordinary!.run.id)
  expect(await pickup()).toBeNull()
  await report({ supportsRework: true, supportsExactRestore: true })
  expect((await pickup())?.rework?.source).toMatchObject({ digest })
  expect(await pickup()).toBeNull()
})

scenario.each([
  ['removed protected reference', []],
  ['substituted patch digest', [`protected:${'b'.repeat(64)}`]],
  ['missing digest', ['protected:']],
  ['malformed digest', ['protected:abc']],
  ['two sources', [`protected:${digest}`, `protected:${'b'.repeat(64)}`]],
  ['duplicate source', [`protected:${digest}`, `protected:${digest}`]],
] as const)('AC-SD-06 blocks protected rework with %s', async (_, artifacts) => {
  const { id, db, ids, step, status, dispatch, report, pickup } = await returnedDelivery()
  await report({ supportsRework: true, supportsExactRestore: true })
  await step()
  expect((await status(id)).status).toBe('queued')
  // Simulate damage after review, including the case where the evidence digest is still valid.
  await db.query(`update records set data=jsonb_set(data,'{artifacts}',$2) where id=$1`, [
    ids.submissionId,
    JSON.stringify([diff, ...artifacts]),
  ])
  expect(await pickup()).toBeNull()
  await step()
  expect((await status(id)).reason).toBe('REWORK_SOURCE_INVALID')
  await expect(dispatch(id, 'POST')).rejects.toMatchObject({ code: 'REWORK_SOURCE_INVALID' })
  expect(await pickup()).toBeNull()
})

scenario('AC-SD-05 feedback with a diff alone stays compatible with context-only devices', async () => {
  const { id, step, changes, finish, pickup, status } = await delivery()
  const legacy = [diff, 'workspace:previous', 'runner:previous']
  await changes('Draft', 'Add a test', legacy)
  await finish()
  await step()
  expect((await status(id)).status).toBe('queued')
  const job = await pickup()
  expect(job?.rework?.artifacts).toEqual(legacy)
  expect(job?.rework).not.toHaveProperty('source')
})

scenario('AC-SD-06 a replaced grant cannot claim the original local source', async () => {
  const { id, db, step, status, dispatch, report, pickup, route } = await returnedDelivery()
  await report({ supportsRework: true, supportsExactRestore: true })
  await step()
  expect((await status(id)).status).toBe('queued')
  await db.query('update routing_bindings set generation=generation+1 where id=$1', [route.bindingId])
  expect(await pickup()).toBeNull()
  await step()
  expect((await status(id)).reason).toBe('REWORK_SOURCE_UNAVAILABLE')
  await expect(dispatch(id, 'POST')).rejects.toMatchObject({ code: 'REWORK_SOURCE_UNAVAILABLE' })
  expect(await pickup()).toBeNull()
})

scenario(
  'changes wait for the old run, then dispatch once with accepted ownership and versioned feedback',
  async () => {
    const { id, botId, changes, finish, status, step, pickup, admin } = await delivery()
    const ids = await changes()
    const returned = await (await admin()).issue(id)
    expect(returned).toMatchObject({ assignment: 'accepted', assigneeId: botId, status: 'In Progress' })
    expect(await status(id)).toMatchObject({ status: 'waiting', botId })
    await step()
    expect(await pickup()).toBeNull()
    await finish()
    await step()
    await step()
    expect(await status(id)).toEqual({ status: 'queued', reason: 'AWAITING_PICKUP', botId })
    const rework = await pickup()
    expect(rework?.issue).toEqual(returned)
    expect(rework?.run.data?.background).toBe(true)
    expect(rework?.rework).toEqual({
      ...ids,
      version: 1,
      comment: 'Add a test',
      summary: 'Draft',
      artifacts: ['patch'],
      evidence: ['test log'],
      limitations: 'Local only',
    })
    await finish(rework!.run.id)
    await step()
    expect(await pickup()).toBeNull()
    expect((await status(id)).status).toBe('idle')
  },
)

scenario('a new review supersedes the older wake and never merges its feedback', async () => {
  const { changes, finish, step, pickup } = await delivery()
  await changes()
  const ids = await changes('Second draft', 'Fix the query')
  await finish()
  await step()
  expect((await pickup())?.rework).toMatchObject({
    ...ids,
    version: 2,
    summary: 'Second draft',
    comment: 'Fix the query',
  })
})

scenario('policy opt-in cannot replay a review, and a manual pickup gets only safe feedback', async () => {
  const { id, changes, finish, step, pickup, policy, dispatch, status } = await delivery()
  await policy('accept')
  await changes('Draft', 'password=synthetic')
  await finish()
  await policy('execute', true)
  await step()
  expect((await status(id)).status).toBe('idle')
  expect(await pickup()).toBeNull()
  await dispatch(id, 'POST')
  const manual = await pickup()
  expect(manual?.run.data?.background).toBe(false)
  expect(manual?.rework?.comment).toBe('[redacted]')
})

scenario('a downgraded Runner cannot take manual rework or starve a later task on the same binding', async () => {
  const { id, db, changes, finish, dispatch, pickup, assign } = await delivery()
  await changes()
  await finish()
  await db.query(`update routing_devices set report=report-'supportsRework'`)
  await expect(dispatch(id, 'POST')).rejects.toMatchObject({ code: 'REWORK_UNSUPPORTED' })
  await db.query(`update routing_devices set report=report||'{"supportsRework":true}'`)
  await dispatch(id, 'POST')
  await db.query(`update routing_devices set report=report-'supportsRework'`)
  const next = await assign()
  await dispatch(next.id, 'POST')
  expect((await pickup())?.issue.id).toBe(next.id)
  expect(await pickup()).toBeNull()
})

scenario('manual assignment pickup consumes an unprocessed review even after the run finishes', async () => {
  const { id, changes, finish, step, pickup, dispatch, status } = await delivery()
  const ids = await changes()
  await finish()
  await dispatch(id, 'POST')
  const manual = await pickup()
  expect(manual?.rework).toMatchObject(ids)
  await finish(manual!.run.id)
  await step()
  expect((await status(id)).status).toBe('idle')
  expect(await pickup()).toBeNull()
})

scenario('pauses, budget and Runner capability are retryable, but policy withdrawal is final', async () => {
  const { id, db, changes, finish, step, status, pickup, policy } = await delivery()
  await changes()
  await finish()
  await db.query(`insert into delivery_stops(scope,target_id,reason,stopped) values('workspace',tenant(),'Test',true)`)
  await step()
  expect((await status(id)).reason).toBe('ACTIVITY_DENIED')
  await db.query(`update delivery_stops set stopped=false; update agent_placements set daily_runs=1`)
  await step()
  expect((await status(id)).reason).toBe('BUDGET_EXHAUSTED')
  await db.query(`update agent_placements set daily_runs=10`)
  await step()
  expect((await status(id)).status).toBe('queued')
  await db.query(`update routing_devices set report=report-'supportsRework'`)
  expect(await pickup()).toBeNull()
  await step()
  expect((await status(id)).reason).toBe('REWORK_UNSUPPORTED')
  await db.query(`update routing_devices set report=report||'{"supportsRework":true}'`)
  await step()
  expect((await status(id)).status).toBe('queued')
  await policy('notify')
  await policy('execute', true)
  await step()
  expect(await pickup()).toBeNull()
  expect((await status(id)).status).toBe('idle')
})

scenario('a newer submission fences pickup even without another issue version change', async () => {
  const { id, db, changes, finish, step, pickup, status, admin, dispatch, botId, space } = await delivery()
  await changes()
  await finish()
  await step()
  expect((await status(id)).status).toBe('queued')
  const current = await (await admin()).issue(id)
  const owner = await tenant(db, { id: botId, name: '' }, space)
  await owner.record('submission', { status: 'open', revision: current.revision, version: 2 }, id)
  expect(await pickup()).toBeNull()
  await step()
  expect((await status(id)).status).toBe('idle')
  await dispatch(id, 'POST')
  const manual = await pickup()
  expect(manual?.issue.version).toBe(current.version)
  expect(manual).not.toHaveProperty('rework')
})

scenario('an issue edit fences queued rework even if the delivery revision stays current', async () => {
  const { id, changes, finish, step, pickup, admin, status } = await delivery()
  await changes()
  await finish()
  await step()
  expect((await status(id)).status).toBe('queued')
  const owner = await admin()
  const issue = await owner.issue(id)
  const edited = await owner.update(id, { version: issue.version, priority: 'High' })
  expect(edited.revision).toBe(issue.revision)
  await step()
  expect((await status(id)).status).toBe('idle')
  expect(await pickup()).toBeNull()
})

scenario('a silent Jira review cannot replay when automation is enabled', async () => {
  const { id, db, changes, finish, step, pickup, status } = await delivery()
  await db.query(`update issues set fields='{"jira":{"automation":false}}' where id=$1`, [id])
  await changes()
  await finish()
  await db.query(`update issues set fields='{}' where id=$1`, [id])
  await step()
  expect((await status(id)).status).toBe('idle')
  expect(await pickup()).toBeNull()
})

scenario('revoking and restoring the reviewer’s access does not revive a queued review', async () => {
  const { id, db, changes, finish, step, pickup, status, admin } = await delivery()
  await changes()
  await finish()
  await step()
  expect((await status(id)).status).toBe('queued')
  const reviewer = await admin()
  const issue = await reviewer.issue(id)
  await db.query(`insert into project_roles(project_id,actor_id,role) values($1,principal(),'none')`, [issue.projectId])
  await db.query(`delete from project_roles where actor_id=principal()`)
  await step()
  expect((await status(id)).status).toBe('idle')
  expect(await pickup()).toBeNull()
})
