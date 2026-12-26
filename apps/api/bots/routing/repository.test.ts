import { expect, onTestFinished } from 'vitest'
import { acceptAssignment, register, startRun } from '../../../../modules/execution/index.ts'
import type { RecordItem, Run } from '../../../../packages/contracts/index.ts'
import type { Context } from '../../core.ts'
import { scope } from '../../session.ts'
import { fixture, scenario } from './automatic.fixture.ts'
import { automaticRoute, device } from './index.ts'

const actions = new Map<string, (c: Context) => Promise<unknown>>()
register((method, path, fn) => actions.set(method + ' ' + path, fn))

type Workspace = Pick<Awaited<ReturnType<typeof fixture>>, 'c' | 'place'>

async function desktop({ c, place }: Workspace, runnerId?: string) {
  const route = await place(1, false, 'demo', runnerId)
  async function report(
    repositories: string[],
    { approved = [route.bindingId], paused = false, workspaceId = c.workspace.id } = {},
  ) {
    try {
      await device(c.db, workspaceId, route.runnerId, 'report', {
        credential: route.credential,
        accepting: true,
        isolated: true,
        engines: ['codex'],
        modes: ['scratch', 'worktree'],
        profiles: [
          { key: 'local', fingerprint: 'v1', status: 'ready', name: 'Synthetic', engine: 'codex', auth: 'local' },
        ],
        approved,
        paused,
        approvedAgents: [route.agentId],
        backgroundAgents: [route.agentId],
        repositories,
        tools: [],
        slots: 1,
        os: 'darwin',
        arch: 'arm64',
      })
    } finally {
      await scope(c.db, c.workspace.id, c.actor.id)
    }
  }
  function post(id: string, action: 'heartbeat' | 'submit' | 'finish', credential = route.credential) {
    return actions.get('POST /runs/:id/' + action)!({
      ...c,
      params: { id },
      body: { credential, summary: 'Synthetic' },
    })
  }
  return { route, report, post }
}

scenario.each(['alias', 'approval'])(
  'AC-SD-01/02 revoking the Desktop %s invalidates the lease after reapproval',
  async (withdrawal) => {
    const setup = await fixture()
    const { c, issue, close } = setup
    try {
      const { route, report, post } = await desktop(setup)
      await report(['other'])
      expect(await automaticRoute(c, issue)).toEqual({ bindingId: null, reason: 'REPOSITORY_DENIED' })
      await report(['demo', 'other'])
      expect(await automaticRoute(c, issue)).toEqual({ bindingId: route.bindingId, reason: null })
      const run = await startRun({ ...c, automaticDispatch: true, body: route })
      await report(['demo'])
      await expect(post(run.id, 'heartbeat')).resolves.toMatchObject({ id: run.id })
      await report(['demo'], { approved: [], paused: true })
      await report(['demo'])
      await expect(post(run.id, 'heartbeat')).resolves.toMatchObject({ id: run.id })
      if (withdrawal === 'alias') {
        await report(['other'])
        await expect(post(run.id, 'heartbeat')).rejects.toMatchObject({ code: 'REPOSITORY_DENIED' })
      } else {
        await report(['demo'], { approved: [] })
        await expect(post(run.id, 'heartbeat')).rejects.toMatchObject({ code: 'DEVICE_REFUSED' })
      }
      await report(['demo'])
      await expect(post(run.id, 'heartbeat')).rejects.toMatchObject({ code: 'ROUTE_REVOKED' })
      await expect(post(run.id, 'submit')).rejects.toMatchObject({ code: 'ROUTE_REVOKED' })
      expect((await c.issue(issue.id)).status).toBe(issue.status)
    } finally {
      await close()
    }
  },
)

scenario('AC-SD-01 same-name workspaces reject foreign Desktop reports, approvals and run results', async () => {
  const first = await fixture()
  onTestFinished(first.close)
  const a = await desktop(first)
  await a.report(['demo'])
  const second = await first.workspace()
  const b = await desktop(second, a.route.runnerId)
  expect(second.c.workspace.name).toBe(first.c.workspace.name)
  expect(second.c.workspace.id).not.toBe(first.c.workspace.id)

  await expect(a.report(['demo'], { workspaceId: second.c.workspace.id })).rejects.toMatchObject({
    code: 'DEVICE_DENIED',
  })
  await b.report(['demo'], { approved: [a.route.bindingId] })
  expect(await automaticRoute(second.c, second.issue)).toEqual({ bindingId: null, reason: 'DEVICE_REFUSED' })
  const accepted = await acceptAssignment(second.c, second.issue)
  const startSecond = () => startRun({ ...second.c, body: { ...b.route, version: accepted.version } })
  await expect(startSecond()).rejects.toMatchObject({ code: 'DEVICE_REFUSED' })

  await scope(first.db, first.c.workspace.id, first.c.actor.id)
  expect(await automaticRoute(first.c, first.issue)).toEqual({ bindingId: a.route.bindingId, reason: null })
  const run = await startRun({ ...first.c, automaticDispatch: true, body: a.route })
  await expect(a.post(run.id, 'heartbeat', b.route.credential)).rejects.toMatchObject({ code: 'DEVICE_DENIED' })
  await expect(a.post(run.id, 'submit', b.route.credential)).rejects.toMatchObject({ code: 'DEVICE_DENIED' })
  await expect(a.post(run.id, 'submit')).resolves.toMatchObject({ data: { runId: run.id, version: 1 } })
  await scope(second.db, second.c.workspace.id, second.c.actor.id)
  await expect(b.post(run.id, 'submit', a.route.credential)).rejects.toMatchObject({ code: 'RUN_NOT_FOUND' })
  expect(await second.c.issue(second.issue.id)).toEqual(accepted)
  await b.report(['demo'])
  await expect(startSecond()).resolves.toMatchObject({ data: { bindingId: b.route.bindingId } })
})

scenario('AC-SD-02 reconnect after lease loss cannot renew or deliver over the replacement run', async () => {
  const setup = await fixture()
  onTestFinished(setup.close)
  const { c, db, issue } = setup
  const { route, report, post } = await desktop(setup)
  await report(['demo'])
  const accepted = await acceptAssignment(c, issue)
  const start = () => startRun({ ...c, manualDispatch: true, body: { ...route, version: accepted.version } })
  const old = await start()
  await expect(post(old.id, 'heartbeat')).resolves.toMatchObject({ id: old.id, status: 'running' })

  await db.query("update routing_devices set last_seen=clock_timestamp()-interval '3 minutes' where id=$1", [
    route.runnerId,
  ])
  await expect(post(old.id, 'heartbeat')).rejects.toMatchObject({ code: 'DEVICE_OFFLINE' })
  await db.query("update runs set lease_until=clock_timestamp()-interval '1 second' where id=$1", [old.id])
  await report(['demo'])
  const lateActions = ['heartbeat', 'submit', 'finish'] as const
  for (const action of lateActions) {
    await expect(post(old.id, action)).rejects.toMatchObject({ code: 'LEASE_EXPIRED' })
  }
  expect(await c.issue(issue.id)).toMatchObject({
    assignment: 'accepted',
    assigneeId: c.actor.id,
    status: issue.status,
  })

  const current = await start()
  expect(current.id).not.toBe(old.id)
  await expect(post(current.id, 'heartbeat')).resolves.toMatchObject({ id: current.id })
  await expect(post(current.id, 'submit')).resolves.toMatchObject({ data: { runId: current.id, version: 1 } })
  for (const action of lateActions) {
    await expect(post(old.id, action)).rejects.toMatchObject({ code: 'STALE_RUN' })
  }
  await expect(post(current.id, 'finish')).resolves.toMatchObject({ status: 'succeeded' })
  const history = (await actions.get('GET /issues/:ref/context')!(c)) as { records: RecordItem[]; runs: Run[] }
  expect(history.runs).toHaveLength(2)
  expect(history.runs).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: old.id, status: 'lost' }),
      expect.objectContaining({ id: current.id, status: 'succeeded' }),
    ]),
  )
  expect(history.records.filter((r) => r.kind === 'submission')).toMatchObject([
    { data: { runId: current.id, version: 1, status: 'open' } },
  ])
})
