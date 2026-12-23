import { fixture } from './fixture.ts'
import type { Issue, Run, RecordItem, Page } from '../packages/sdk/index.ts'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
const f = await fixture('Team', 'APP')
const [lead, front, back, reviewer] = await Promise.all([
  f.agent('Lead'),
  f.agent('UI'),
  f.agent('API'),
  f.agent('Reviewer'),
])
const parent = await lead.client.post<Issue>('/issues', {
  projectId: f.project.id,
  title: 'Deliver search',
  type: 'Epic',
  criteria: ['integration'],
})
const create = (title: string) =>
  lead.client.post<Issue>('/issues', { title, parentId: parent.id, projectId: f.project.id, criteria: ['unit'] })
const children = await Promise.all([create('UI search'), create('Search endpoint')])
await f.admin.post('/automations', {
  name: 'Notify lead',
  projectId: f.project.id,
  trigger: 'children.completed',
  action: 'notify',
  targetId: lead.actor.id,
})
const start = (actor: typeof lead, item: Issue) => actor.client.post<Run>(`/issues/${item.id}/start`, { claim: true })
const [uiRun, apiRun] = await Promise.all([start(front, children[0]!), start(back, children[1]!)])
assert.equal((await lead.client.get<Page<Run>>('/runs')).items.filter((r) => r.status === 'running').length, 2)
const handoff = await front.client.post<RecordItem>(`/issues/${uiRun.issueId}/handoffs`, {
  toId: lead.actor.id,
  summary: 'UI tests passed; check integration',
})
await lead.client.post(`/records/${handoff.id}/resolve`, { accept: true })
assert.equal((await lead.client.get<Run>(`/runs/${uiRun.id}`)).status, 'canceled')
const transferred = await lead.client.post<Run>(`/issues/${uiRun.issueId}/start`)
async function complete(actor: typeof lead, run: Run) {
  const sub = await actor.client.post<RecordItem>(`/runs/${run.id}/submit`, {
    summary: 'Synthetic delivery',
    artifacts: ['synthetic-check.json'],
    reviewerId: reviewer.actor.id,
  })
  await reviewer.client.post(`/submissions/${sub.id}/review`, {
    decision: 'approve',
    verification: [{ index: 0, result: 'passed' }],
  })
  await actor.client.post(`/runs/${run.id}/finish`)
  const closed = await actor.client.patch<Issue>(`/issues/${run.issueId}`, { status: 'Done' })
  assert.equal(closed.status, 'Done')
}
await Promise.all([complete(lead, transferred), complete(back, apiRun)])
assert.equal((await lead.client.get<Issue>('/issues/' + parent.id)).status, 'To Do')
let notified = false
for (let i = 0; i < 20 && !notified; i++) {
  await delay(1000)
  notified = (await lead.client.get<Page<RecordItem>>('/inbox')).items.some((n) => n.issueId === parent.id)
}
assert(notified)
await complete(lead, await start(lead, parent))
console.log(
  JSON.stringify({
    agents: 4,
    parallel: 2,
    handoff: handoff.id,
    parent: parent.key,
    notified,
    verified: 3,
    scope: 'synthetic API principals; real Worker and independent reviewer, no provider calls',
  }),
)
