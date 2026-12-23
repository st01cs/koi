import { issueSchema } from '../packages/contracts/index.ts'
import { chromium } from 'playwright'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { fixture, baseUrl } from './fixture.ts'
import { connect } from '../apps/mcp/client.ts'
import { type Issue, type RecordItem, type Page, type Project, ClientError } from '../packages/sdk/index.ts'
const f = await fixture('Acceptance', 'WEB'),
  admin = f.admin,
  agent = await f.agent('Agent')
const env = {
  ...process.env,
  API_URL: baseUrl,
  API_TOKEN: agent.token,
  WORKSPACE_ID: f.workspace.id,
  PROJECT_ID: f.project.id,
  CLI_HOME: mkdtempSync(join(tmpdir(), 'verification-')),
}
function cli(name: string, params: unknown, token = agent.token) {
  return JSON.parse(
    execFileSync(process.execPath, ['dist/cli.js', ...name.split(' '), '--json', '--input', '-'], {
      env: { ...env, API_TOKEN: token },
      input: JSON.stringify(params),
      encoding: 'utf8',
    }),
  )
}
const log = (ac: string, observed: unknown) => console.log(JSON.stringify({ ac, observed }))
const projectId = f.project.id
const issue = await admin.post<Issue>('/issues', { projectId, title: 'Title only' })
const ref = issue.key
assert.equal(cli('issue get', { ref }).id, issue.id)
const second = cli('issue update', { ref, version: issue.version, title: 'CLI edit' })
const mcp = await connect(env)
try {
  const get = await mcp.callTool({ name: 'issue_get', arguments: { ref } })
  assert.equal(issueSchema.parse(get.structuredContent).version, second.version)
  const outcome = await mcp.callTool({
    name: 'issue_update',
    arguments: { ref, version: second.version, title: 'MCP edit' },
  })
  assert.equal(issueSchema.parse(outcome.structuredContent).version, 3)
  assert.equal(issueSchema.parse(outcome.structuredContent).id, issue.id)
  const stale = await mcp.callTool({ name: 'issue_update', arguments: { ref, version: 1, title: 'Stale' } })
  assert(stale.isError)
} finally {
  await mcp.close()
}
assert.equal((await admin.get<Issue>('/issues/' + issue.id)).title, 'MCP edit')
const exe = process.env.CHROMIUM ?? '/Applications/Chromium.app/Contents/MacOS/Chromium'
const browser = await chromium.launch(existsSync(exe) ? { executablePath: exe } : {})
try {
  const page = await browser.newPage()
  page.setDefaultTimeout(7500)
  await page.goto(process.env.WEB_URL ?? 'http://localhost:4311')
  await page.fill('[name=email]', f.owner.email)
  await page.fill('[name=password]', f.owner.password)
  await page.getByTestId('auth-submit').click()
  const detail = page.waitForResponse((r) => r.url().endsWith(`/issues/${issue.id}`))
  await page.getByTestId('issue-' + ref).click()
  await page.getByRole('heading', { name: 'MCP edit' }).waitFor()
  assert.equal((await (await detail).json()).version, 3)
} finally {
  await browser.close()
}
log('AC-04', { ref, id: issue.id, versions: [1, 2, 3], rest: 'MCP edit', web: 'MCP edit', stale: 'rejected' })
const p = await admin.post<Project>('/projects', { key: 'OPS', name: 'Operations' })
const epic = await admin.post<Issue>('/issues', { projectId, title: 'Parent', type: 'Epic' })
const dep = await admin.post<Issue>('/issues', { projectId: p.id, title: 'Cross project' })
const path = '/issues/' + issue.id
await admin.patch(path, { parentId: epic.id, blockedBy: [dep.id] })
const cycle = (id: string, data: unknown) =>
  assert.rejects(admin.patch('/issues/' + id, data), (e) => e instanceof ClientError && e.code === 'CYCLIC_WAIT')
await cycle(epic.id, { parentId: issue.id })
await cycle(dep.id, { blockedBy: [issue.id] })
await admin.patch('/issues/' + dep.id, { blockedBy: [epic.id] })
const workflow = {
  workflows: { Epic: { statuses: f.project.statuses, transitions: f.project.transitions, waitForChildren: true } },
}
await assert.rejects(
  admin.patch('/projects/' + projectId, workflow),
  (e) => e instanceof ClientError && e.code === 'CYCLIC_WAIT',
)
await admin.patch('/issues/' + dep.id, { blockedBy: [] })
await admin.patch('/projects/' + projectId, workflow)
await cycle(dep.id, { blockedBy: [epic.id] })
await assert.rejects(
  admin.patch('/issues/' + epic.id, { status: 'Done' }),
  (e) => e instanceof ClientError && e.code === 'CHILDREN_OPEN',
)
assert.equal((await admin.get<Issue>(path)).ready, false)
await admin.patch('/issues/' + dep.id, { status: 'Done' })
assert.equal((await admin.get<Issue>(path)).ready, true)
log('AC-06', 'cross project dependency gated readiness; independent parent, dependency and mixed cycles rejected')
const record = (kind: string, data: Record<string, unknown>, issueId?: string) =>
  admin.post<RecordItem>('/records', { projectId, issueId, kind, data })
const comment = await record('comment', { body: '@Agent Please check', mentions: [agent.actor.id] }, issue.id)
const answer = await agent.client.post<RecordItem>('/records', {
  issueId: issue.id,
  kind: 'comment',
  data: { body: 'Reply', replyTo: comment.id },
})
assert.equal(answer.data.replyTo, comment.id)
const timeline = await admin.get<Page<{ action: string }>>('/events?issueId=' + issue.id)
assert.equal(timeline.items.filter((e) => e.action === 'record.comment').length, 2)
const decision = await admin.post<RecordItem>(path + '/decisions', { question: 'Approve?', toId: agent.actor.id })
const inbox = await agent.client.get<Page<RecordItem>>('/inbox')
assert(inbox.items.length >= 2)
for (const n of inbox.items) await agent.client.post(`/inbox/${n.id}/read`, { read: true })
const pending = await admin.get<Page<RecordItem>>('/records?kind=decision')
assert.equal(pending.items[0]?.data.status, 'open')
assert.equal((await admin.get<Issue>(path)).assigneeId, null)
await agent.client.post(`/records/${decision.id}/resolve`, { answer: 'Yes' })
const doc = await record('doc', { title: 'Spec', body: 'Initial #1' })
await admin.patch('/records/' + doc.id, { updatedAt: doc.updatedAt, data: { body: 'Version two' } })
const versions = await admin.get<Page<RecordItem>>(`/records/${doc.id}/document`)
assert.equal(versions.total, 2)
await assert.rejects(
  admin.patch('/records/' + doc.id, { updatedAt: doc.updatedAt, data: { body: 'stale' } }),
  (e) => e instanceof ClientError && e.code === 'VERSION_CONFLICT',
)
log(
  'AC-10/11',
  'reply, mention, inbox read left responsibility and decision unchanged; 2 persisted document versions, stale write rejected',
)
const s1 = await record('sprint', { name: 'A', status: 'active' }),
  s2 = await record('sprint', { name: 'B', status: 'planned' })
await admin.patch(path, { sprintId: s1.id, rank: 5 })
assert.equal((await admin.get<Page<Issue>>(`/issues?projectId=${projectId}&sort=rank`)).items[0]?.id, issue.id)
await admin.patch('/records/' + s2.id, { data: { status: 'active' } })
await admin.patch('/records/' + s1.id, { data: { status: 'closed', nextSprintId: s2.id } })
assert.equal((await admin.get<Issue>(path)).sprintId, s2.id)
await assert.rejects(
  admin.patch(path, { sprintId: s1.id }),
  (e) => e instanceof ClientError && e.code === 'SPRINT_UNAVAILABLE',
)
await admin.patch('/records/' + s2.id, { data: { status: 'closed' } })
assert.equal((await admin.get<Issue>(path)).sprintId, null)
const history = await admin.get<Page<{ data: { sprintMove?: { from: string | null; to: string | null } } }>>(
  '/events?issueId=' + issue.id,
)
assert.deepEqual(history.items.flatMap((e) => (e.data.sprintMove ? [e.data.sprintMove] : [])).reverse(), [
  { from: null, to: s1.id },
  { from: s1.id, to: s2.id },
  { from: s2.id, to: null },
])
await record('component', { name: 'CLI' })
await record('release', { name: 'v1' })
await record('worklog', { minutes: 60 }, issue.id)
for (const kind of ['component', 'release', 'worklog']) {
  const entries = await admin.get<Page<RecordItem>>(`/records?projectId=${projectId}&kind=${kind}`)
  assert.equal(entries.total, 1)
  if (kind === 'worklog') assert.equal(entries.items[0]?.data.minutes, 60)
}
await admin.patch(path, { status: 'Done' })
assert.equal((await admin.get<Issue>('/issues/' + epic.id)).status, 'To Do')
log(
  'AC-12',
  'closed A moved pending work into B; rejected closed sprint; closing B returned work to backlog; 3 moves and 60 min read back; parent unaffected',
)
const sprint = await record('sprint', { name: 'C', status: 'active' })
for (const source of ['dc', 'cloud']) {
  const input = {
    source,
    projectId,
    mode: 'csv',
    csv: `Issue key,Summary,Status\n${source.toUpperCase()}-7,CSV acceptance ${source},To Do`,
  }
  const request = async (action: string, jobId?: string) =>
    source === 'dc'
      ? cli('import ' + action, jobId ? { jobId } : input, admin.token)
      : action === 'preview'
        ? admin.post('/imports', input)
        : action === 'confirm'
          ? admin.post(`/imports/${jobId}/confirm`)
          : admin.get('/imports/' + jobId)
  const job = await request('preview')
  assert.equal(job.status, 'preview')
  await request('confirm', job.id)
  let result = await request('report', job.id)
  for (let i = 0; i < 30 && result.status === 'running'; i++) {
    await delay(1000)
    result = await request('report', job.id)
  }
  assert.equal(result.status, 'completed')
  assert.equal(result.created, 1)
  const target = result.rows[0].issueId
  const moved = await admin.patch<Issue>('/issues/' + target, { status: 'In Progress', sprintId: sprint.id })
  assert.equal(moved.sprintId, sprint.id)
  assert.equal(moved.status, 'In Progress')
  log('AC-18', {
    source,
    via: source === 'dc' ? 'CLI' : 'REST',
    target: moved.key,
    scheduled: true,
    status: moved.status,
  })
}
