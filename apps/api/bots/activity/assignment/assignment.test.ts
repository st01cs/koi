import { randomUUID } from 'node:crypto'
import { expect } from 'vitest'
import type { Context } from '../../../core.ts'
import { tenant } from '../../../session.ts'
import { lease, register } from '../../dispatch/index.ts'
import { fixture, scenario } from '../../routing/automatic.fixture.ts'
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
    const { bindingId, credential } = await place(1)
    const runner = (await db.query('select id from routing_devices')).rows[0].id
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
      actor.body = { manual: true, acceptPending: true, bindingId, version: (await actor.issue(ref)).version }
      return handlers.get(verb)!(actor)
    }
    return { db, close, botId, admin, assign, policy, step, status, pickup, dispatch }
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
