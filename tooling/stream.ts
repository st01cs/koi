import { fixture, baseUrl } from './fixture.ts'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import type { Issue, Page } from '../packages/sdk/index.ts'
const { admin, workspace, project } = await fixture('SSE')
const issue = await admin.post<Issue>('/issues', { title: 'Stream', projectId: project.id })
const headers = { Authorization: `Bearer ${admin.token}` }
const open = async (after: string) => {
  const response = await fetch(`${baseUrl}/api/v1/stream?workspaceId=${workspace.id}`, {
    headers: { ...headers, 'last-event-id': after },
    signal: AbortSignal.timeout(25000),
  })
  assert(response.ok)
  return response.body!.pipeThrough(new TextDecoderStream()).getReader()
}
const cursor = async () => (await admin.get<Page<{ seq: string }>>('/events?issueId=' + issue.id)).items[0]!.seq
let after = await cursor(),
  reader = await open(after),
  buffer = ''
async function next() {
  for (;;) {
    const index = buffer.indexOf('\n\n')
    if (index < 0) {
      const { done, value } = await reader.read()
      assert(!done)
      buffer += value
      continue
    }
    const line = buffer.slice(0, index)
    buffer = buffer.slice(index + 2)
    const text = line.split('\n').find((l) => l.startsWith('data: '))
    if (text) return JSON.parse(text.slice(6))
  }
}
async function update(i: number) {
  await admin.patch(`/issues/${issue.id}`, { title: '通知测试 ' + i })
  return cursor()
}
for (let i = 0; i < 10; i++) {
  await delay(53 * i)
  const t = performance.now()
  after = await update(i)
  const row = await next()
  assert.equal(row.issueId, issue.id)
  assert.equal(row.seq, after)
  console.log(JSON.stringify({ seq: after, requestStartToSSEms: Math.round(performance.now() - t) }))
}
await reader.cancel()
const pending = [await update(10), await update(11)]
reader = await open(after)
buffer = ''
assert.deepEqual([(await next()).seq, (await next()).seq], pending)
await reader.cancel()
console.log(JSON.stringify({ offline: 2, replayed: 2 }))
