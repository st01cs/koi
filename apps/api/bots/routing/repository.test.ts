import { expect } from 'vitest'
import { register, startRun } from '../../../../modules/execution/index.ts'
import type { Context } from '../../core.ts'
import { scope } from '../../session.ts'
import { fixture, scenario } from './automatic.fixture.ts'
import { automaticRoute, device } from './index.ts'

scenario.each(['alias', 'approval'])(
  'AC-SD-01/02 revoking the Desktop %s invalidates the lease after reapproval',
  async (withdrawal) => {
    const { c, db, issue, place, close } = await fixture()
    try {
      const route = await place(1, false, 'demo')
      async function report(repositories: string[], approved = true, paused = false) {
        await device(db, c.workspace.id, route.runnerId, 'report', {
          credential: route.credential,
          accepting: true,
          isolated: true,
          engines: ['codex'],
          modes: ['scratch', 'worktree'],
          profiles: [
            { key: 'local', fingerprint: 'v1', status: 'ready', name: 'Synthetic', engine: 'codex', auth: 'local' },
          ],
          approved: approved ? [route.bindingId] : [],
          paused,
          approvedAgents: [route.agentId],
          backgroundAgents: [route.agentId],
          repositories,
          tools: [],
          slots: 1,
          os: 'darwin',
          arch: 'arm64',
        })
        await scope(db, c.workspace.id, c.actor.id)
      }
      await report(['other'])
      expect(await automaticRoute(c, issue)).toEqual({ bindingId: null, reason: 'REPOSITORY_DENIED' })
      await report(['demo', 'other'])
      expect(await automaticRoute(c, issue)).toEqual({ bindingId: route.bindingId, reason: null })
      c.automaticDispatch = true
      c.body = route
      const run = await startRun(c)
      c.automaticDispatch = false
      const actions = new Map<string, (c: Context) => Promise<unknown>>()
      register((method, path, fn) => actions.set(method + ' ' + path, fn))
      c.params = { id: run.id }
      c.body = { credential: route.credential, summary: 'Synthetic' }
      const post = (action: string) => actions.get('POST /runs/:id/' + action)!(c)
      await report(['demo'])
      await expect(post('heartbeat')).resolves.toMatchObject({ id: run.id })
      await report(['demo'], false, true)
      await report(['demo'])
      await expect(post('heartbeat')).resolves.toMatchObject({ id: run.id })
      if (withdrawal === 'alias') {
        await report(['other'])
        await expect(post('heartbeat')).rejects.toMatchObject({ code: 'REPOSITORY_DENIED' })
      } else {
        await report(['demo'], false)
        await expect(post('heartbeat')).rejects.toMatchObject({ code: 'DEVICE_REFUSED' })
      }
      await report(['demo'])
      await expect(post('heartbeat')).rejects.toMatchObject({ code: 'ROUTE_REVOKED' })
      await expect(post('submit')).rejects.toMatchObject({ code: 'ROUTE_REVOKED' })
      expect((await c.issue(issue.id)).status).toBe(issue.status)
    } finally {
      await close()
    }
  },
)
