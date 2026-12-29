import { randomUUID } from 'node:crypto'
import { expect } from 'vitest'
import { acceptAssignment, startRun } from '../../../../modules/execution/index.ts'
import { fixture, scenario } from './automatic.fixture.ts'
import { automaticRoute } from './index.ts'

scenario('automatic routing falls back within scope and requires both background approvals', async () => {
  const { c, db, issue, place, close } = await fixture()
  try {
    const choose = () => automaticRoute(c, issue)
    expect(await choose()).toEqual({ bindingId: null, reason: 'NO_CONFIGURATION' })
    const first = await place(10),
      second = await place(1)
    expect(await choose()).toEqual({ bindingId: first.bindingId, reason: null })
    await db.query(`insert into delivery_stops(scope,target_id,reason,stopped) values('agent',$1,'Test',true)`, [
      first.agentId,
    ])
    expect(await choose()).toEqual({ bindingId: second.bindingId, reason: null })
    await db.query(`update agent_placements set scope_id=uuidv7() where agent_id=$1`, [second.agentId])
    expect(await choose()).toEqual({ bindingId: null, reason: 'EXECUTION_STOPPED' })
    await db.query(`update delivery_stops set stopped=false; update agent_placements set background=false`)
    expect(await choose()).toEqual({ bindingId: null, reason: 'BACKGROUND_PLATFORM_DISABLED' })
    await db.query(`update agent_placements set scope_id=null,background=true`)
    await db.query(
      `update routing_devices set report=report-'backgroundAgents' where id=(select runner_id from agent_placements where agent_id=$1)`,
      [first.agentId],
    )
    expect(await choose()).toEqual({ bindingId: second.bindingId, reason: null })
    await db.query(`insert into routing_budgets(bot_id,daily_runs,slots) values(principal(),0,1)`)
    expect(await choose()).toEqual({ bindingId: null, reason: 'BUDGET_EXHAUSTED' })
    await db.query(`update routing_budgets set daily_runs=1`)
    await db.query(`update members set capabilities='{}'`)
    expect(await choose()).toEqual({ bindingId: null, reason: 'CAPABILITY_REQUIRED' })
  } finally {
    await close()
  }
})

scenario('project approval alone does not grant background access and a later approval restores routing', async () => {
  const { c, db, issue, place, close } = await fixture()
  try {
    const { runnerId, agentId, bindingId } = await place(10)
    const choose = () => automaticRoute(c, issue)
    const denied = { bindingId: null, reason: 'BACKGROUND_DENIED' }
    await db.query(`update routing_devices set report=report-'backgroundAgents' where id=$1`, [runnerId])
    expect(await choose()).toEqual(denied)
    const reportBlocks = (id: string) =>
      db.query(`update routing_devices set report=report || $2::jsonb where id=$1`, [
        runnerId,
        { backgroundBlocks: [{ agentId: id, reason: 'BACKGROUND_PERMISSION_REQUIRED' }] },
      ])
    await reportBlocks(randomUUID())
    expect(await choose()).toEqual(denied)
    await reportBlocks(agentId)
    expect(await choose()).toEqual({ bindingId: null, reason: 'BACKGROUND_PERMISSION_REQUIRED' })
    await db.query(`update agent_placements set background=false where agent_id=$1`, [agentId])
    expect(await choose()).toEqual({ bindingId: null, reason: 'BACKGROUND_PLATFORM_DISABLED' })
    await db.query(`update agent_placements set background=true where agent_id=$1`, [agentId])
    await db.query(`update routing_devices set report=(report-'backgroundBlocks') || $2::jsonb where id=$1`, [
      runnerId,
      { backgroundAgents: [agentId] },
    ])
    expect(await choose()).toEqual({ bindingId, reason: null })
  } finally {
    await close()
  }
})

scenario(
  'only coordinator-authorized automatic pickup accepts, with background approval and daily budget',
  async () => {
    const { c, db, issue, place, close, create } = await fixture()
    try {
      const manual = await place(20, true),
        route = await place(5)
      expect(await automaticRoute(c, issue)).toEqual({ bindingId: route.bindingId, reason: null })
      c.body = { ...route, automaticDispatch: true }
      await expect(startRun(c)).rejects.toMatchObject({ code: 'NOT_ACCEPTED' })
      c.automaticDispatch = true
      async function denied(body: typeof route, code: string) {
        await db.query('savepoint pickup')
        c.body = body
        await expect(startRun(c)).rejects.toMatchObject({ code })
        await db.query('rollback to pickup')
        expect((await c.issue(c.params.ref!)).assignment).toBe('pending')
      }
      await denied(manual, 'BACKGROUND_DENIED')
      await db.query(`update agent_placements set background=false`)
      await denied(route, 'BACKGROUND_DENIED')
      await db.query(`update agent_placements set background=true`)
      await db.query(`savepoint approval`)
      await db.query(`update routing_devices set report=report-'backgroundAgents'`)
      await denied(route, 'BACKGROUND_DENIED')
      await db.query(`rollback to approval`)
      await db.query(`insert into delivery_stops(scope,target_id,reason,stopped) values('binding',$1,'Test',true)`, [
        route.bindingId,
      ])
      await denied(route, 'EXECUTION_STOPPED')
      await db.query(`update delivery_stops set stopped=false`)
      c.body = route
      const run = await startRun(c)
      expect(run.data?.background).toBe(true)
      expect((await c.issue(issue.id)).assignment).toBe('accepted')
      await db.query(`update runs set status='succeeded' where id=$1`, [run.id])
      const next = await create()
      c.params = { ref: next.id }
      await denied({ ...route, version: next.version }, 'BUDGET_EXHAUSTED')
      expect(await automaticRoute(c, next)).toEqual({ bindingId: null, reason: 'BUDGET_EXHAUSTED' })
      const fallback = await place(1)
      expect(await automaticRoute(c, next)).toEqual({ bindingId: fallback.bindingId, reason: null })
      c.automaticDispatch = false
      c.manualDispatch = true
      c.body = { ...manual, version: next.version }
      expect((await startRun(c)).data?.background).toBe(false)
    } finally {
      await close()
    }
  },
)

scenario(
  'accept-only enforces current membership, capability and pending ownership without starting a run',
  async () => {
    const { c, db, issue, close } = await fixture()
    try {
      await db.query(`update members set role='viewer'`)
      await expect(acceptAssignment(c, issue)).rejects.toMatchObject({ code: 'MEMBER_INELIGIBLE' })
      await db.query(`update members set role='member',capabilities='{}'`)
      await expect(acceptAssignment(c, issue)).rejects.toMatchObject({ code: 'CAPABILITY_REQUIRED' })
      await db.query(`update members set capabilities='{sql}'`)
      await expect(acceptAssignment(c, { ...issue, assigneeId: randomUUID() })).rejects.toMatchObject({
        code: 'NOT_ASSIGNEE',
      })
      const accepted = await acceptAssignment(c, issue)
      expect(accepted.assignment).toBe('accepted')
      await expect(acceptAssignment(c, accepted)).rejects.toMatchObject({ code: 'ASSIGNMENT_CONFLICT' })
      expect((await db.query('select from runs')).rowCount).toBe(0)
    } finally {
      await close()
    }
  },
)

scenario('rework skips Runners without feedback support but ordinary assignments still work', async () => {
  const { c, db, issue, place, close } = await fixture()
  try {
    const old = await place(10)
    await db.query(`update routing_devices set report=report-'supportsRework'`)
    expect(await automaticRoute(c, issue, 'rework')).toEqual({ bindingId: null, reason: 'REWORK_UNSUPPORTED' })
    const capable = await place(1)
    expect(await automaticRoute(c, issue, 'rework')).toEqual({ bindingId: capable.bindingId, reason: null })
    expect(await automaticRoute(c, issue)).toEqual({ bindingId: old.bindingId, reason: null })
  } finally {
    await close()
  }
})
