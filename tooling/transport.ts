import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { fixture, baseUrl } from './fixture.ts'
import type { Issue, Page } from '../packages/sdk/index.ts'
const f = await fixture('Transport'),
  { admin, project } = f,
  runner = await f.agent('Agent')
const setup = await admin.post<{ bindingId: string; pairCode: string; id: string }>('/runners', {
  name: 'Isolated',
  agentId: runner.actor.id,
  adapter: 'codex',
  projectId: project.id,
  requirements: ['linux'],
})
const credential = randomBytes(32).toString('base64url'),
  binding = setup.bindingId
await runner.client.post(`/bindings/${binding}/pair`, { pairCode: setup.pairCode, credential, adapter: 'codex' })
const issue = await admin.post<Issue>('/issues', {
  title: 'Transport only',
  assigneeId: runner.actor.id,
  projectId: project.id,
})
await admin.post('/dispatch', { agentId: runner.actor.id, issueId: issue.id })
const socket = new WebSocket(baseUrl.replace(/^http/, 'ws') + '/api/v1/channel')
await once(socket, 'open', { signal: AbortSignal.timeout(6000) })
const poll = async (environment: string[]) => {
  const response = once(socket, 'message', { signal: AbortSignal.timeout(6000) })
  socket.send(
    JSON.stringify({
      binding,
      token: runner.token,
      workspace: f.workspace.id,
      body: { credential, slots: 1, environment },
    }),
  )
  return JSON.parse((await response)[0].data)
}
try {
  const no = await poll(['codex'])
  assert.equal(no.status, 200)
  assert.equal(no.result.job, null)
  const yes = await poll(['codex', 'linux'])
  assert.equal(yes.result.job.issueId, issue.id)
  assert.equal((await poll(['codex', 'linux'])).result.job, null)
} finally {
  socket.close()
}
await admin.post(`/runners/${setup.id}/stop`, { reason: 'test stop' })
assert.equal((await admin.get<Page<{ status: string }>>('/runners')).items[0]?.status, 'stopped')
console.log(
  'PASS WebSocket: paired Agent; incompatible environment received no work; compatible poll leased the issue once; runner stopped',
)
