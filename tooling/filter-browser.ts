import { chromium } from 'playwright'
import { existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { fixture, baseUrl } from './fixture.ts'
import { Client, type Actor, type Issue, type Page, type RecordItem, type Project } from '../packages/sdk/index.ts'

assert(['127.0.0.1', 'localhost'].includes(new URL(baseUrl).hostname))
const { admin, project, owner } = await fixture('Search', 'FND')
const csv = [
  'Issue key,Summary,Status',
  ...Array.from({ length: 500 }, (_, n) => `TEST-${n + 1},Seed ${n},To Do`),
].join('\n')
const preview = await admin.post<{ id: string }>('/imports', {
  source: 'cloud',
  mode: 'csv',
  projectId: project.id,
  csv,
})
const path = `/imports/${preview.id}`
await admin.post(`${path}/confirm`)
for (let i = 0; i < 80; i++) {
  const job = await admin.get<{ status: string; created: number }>(path + '?limit=1')
  if (job.status === 'completed') {
    assert.equal(job.created, 500)
    break
  }
  await delay(500)
}
const sample = {
  title: '检索 Search',
  priority: 'High',
  labels: ['移动端'],
  fields: { component: 'React', score: 55 },
  rank: Date.now() + 100000,
}
const target = await admin.post<Issue>('/issues', { projectId: project.id, ...sample })
assert.equal(target.key, 'FND-501')
const first = await admin.get<Page<Issue>>('/issues?limit=500')
assert.equal(first.total, 501)
assert(!first.items.some((i) => i.id === target.id))
const exe = process.env.CHROMIUM ?? '/Applications/Chromium.app/Contents/MacOS/Chromium'
const browser = await chromium.launch(existsSync(exe) ? { executablePath: exe } : {})
try {
  const page = await browser.newPage({ viewport: { width: 1480, height: 950 } })
  page.setDefaultTimeout(9000)
  const button = (name: string) => page.getByTestId(name)
  await page.goto(process.env.WEB_URL ?? 'http://localhost:4311')
  await page.fill('[name=email]', owner.email)
  await page.fill('[name=password]', owner.password)
  await button('auth-submit').click()
  await button('nav-list').click()
  await button('issue-FND-1').waitFor()
  await page.getByLabel('筛选工作项').fill('检索 React Search 55')
  await button('issue-FND-501').waitFor()
  await button('filters').click()
  await page.getByLabel('排序', { exact: true }).selectOption('priority')
  await page.getByLabel('优先级', { exact: true }).selectOption('High')
  await page.getByLabel('标签', { exact: true }).fill('移动端')
  await page.getByLabel('分组', { exact: true }).selectOption('status')
  await page.getByLabel('显示字段').selectOption('component')
  await page.getByText('React', { exact: true }).waitFor()
  await page.getByPlaceholder('筛选器名称').fill('跨页检索')
  await page.getByLabel('共享到项目').check()
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await page.locator('option', { hasText: '跨页检索' }).waitFor({ state: 'attached' })
  await page.getByRole('button', { name: '重置', exact: true }).click()
  await button('issue-FND-1').waitFor()
  await page.reload()
  await button('filters').click()
  await page.getByLabel('筛选器', { exact: true }).selectOption({ label: '跨页检索' })
  await button('issue-FND-501').waitFor()
  await page.getByText('React', { exact: true }).waitFor()
  await page.getByLabel('FND-501').check()
  assert.equal(await page.locator('.w-table-row').count(), 1)
  await button('search').click()
  await button('search-input').fill('FND-501')
  await page.getByRole('button', { name: 'FND-501 检索 Search' }).click()
  await button('issue-detail').waitFor()
} finally {
  await browser.close()
}
const other = await admin.post<Project>('/projects', { key: 'PRV', name: 'Private' })
await admin.post('/issues', { projectId: other.id, ...sample })
const agent = await admin.post<{ actor: Actor; token: string }>('/agents', { name: 'Limited' })
await admin.post(`/projects/${project.id}/roles`, { actorId: agent.actor.id, role: 'member' })
const limited = new Client({ baseUrl, token: agent.token })
await admin.post('/records', { projectId: project.id, kind: 'filter', data: { name: 'private' } })
const filters = await limited.get<Page<RecordItem>>('/records?kind=filter')
assert.equal(filters.total, 1)
assert.equal(filters.items[0]?.data.name, '跨页检索')
const query =
  '/issues?' +
  new URLSearchParams({
    q: String(filters.items[0]?.data.q),
    label: '移动端',
    priority: 'High',
    field: 'score',
    value: '55',
  })
assert.equal((await admin.get<Page<Issue>>(query)).total, 2)
const matches = await limited.get<Page<Issue>>(query)
assert.deepEqual(
  matches.items.map((i) => i.id),
  [target.id],
)
console.log(
  JSON.stringify({
    ac: 'AC-08',
    observed:
      '501st issue found via search and filters; saved label, priority, sort, field and group reloaded; one shared filter, private filter hidden; admin sees 2 matches, project member sees only 1',
  }),
)
