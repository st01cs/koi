import { fixture, baseUrl } from './fixture.ts'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import type { Issue, Page } from '../packages/sdk/index.ts'
assert(['127.0.0.1', 'localhost'].includes(new URL(baseUrl).hostname))
const { admin, project } =
  process.env.KOI_LOAD === 'import' ? await (await import('./bot-flow.ts')).setup() : await fixture('CSV-10k', 'DST')
const csv = [
  'Issue key,Issue id,Summary,Issue Type,Status,Parent id',
  ...Array.from(
    { length: 10000 },
    (_, i) =>
      `PERF-${i + 1},${i + 1},迁移测试 ${i + 1},${i % 10 ? 'Task' : 'Epic'},To Do,${i % 10 ? i - (i % 10) + 1 : ''}`,
  ),
].join('\n')
type Job = {
  id: string
  status: string
  created: number
  skipped: number
  failed: number
  conflicts: number
  total: number
  processed: number
}
for (const round of [1, 2]) {
  const start = Date.now()
  const body = { projectId: project.id, source: 'cloud', mode: 'csv', csv }
  const preview = await admin.post<Job>('/imports', body)
  assert.equal(preview.status, 'preview')
  assert.equal(preview.total, 10000)
  let job = await admin.post<Job>(`/imports/${preview.id}/confirm`)
  while (job.status === 'running' && Date.now() - start < 1200000) {
    await delay(4000)
    job = await admin.get<Job>(`/imports/${job.id}?limit=1`)
    console.error(round, job.processed, job.status)
  }
  assert.equal(job.status, 'completed')
  assert.equal(job.failed + job.conflicts, 0)
  assert.equal(round === 1 ? job.created : job.skipped, 10000)
  let count = 0,
    relations = 0
  const related = new Map<string, string>()
  for (let offset = 0; offset < 10000; offset += 500) {
    const page = await admin.get<Page<Issue>>(`/issues?projectId=${project.id}&limit=500&offset=${offset}`)
    assert.equal(page.total, 10000)
    for (const issue of page.items) related.set(issue.title, issue.id)
    for (const issue of page.items) {
      const n = Number(issue.title.split(' ')[1]) - 1
      if (n % 10) {
        assert.equal(issue.parentId, related.get(`迁移测试 ${n - (n % 10) + 1}`))
        relations++
      } else assert.equal(issue.parentId, null)
      count++
    }
  }
  assert.equal(count, 10000)
  assert.equal(relations, 9000)
  console.log(
    JSON.stringify({
      round,
      source: 'synthetic cloud CSV',
      version: admin.version,
      rows: count,
      relationships: relations,
      created: job.created,
      skipped: job.skipped,
      failed: job.failed,
      conflicts: job.conflicts,
      elapsedIncludingVerificationMs: Date.now() - start,
    }),
  )
}
