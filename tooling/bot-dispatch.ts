import assert from 'node:assert/strict'
import { Client, type Issue, type Project, type Bot, type Run } from '../packages/sdk/index.ts'

export async function verify(
  admin: Client,
  bot: Bot,
  self: Client,
  project: Project,
  route: { bindingId: string; credential: string },
) {
  const { bindings } = await admin.get<{ bindings: { id: string; runnerId: string }[] }>(`/bots/${bot.id}/routing`)
  const runnerId = bindings.find((b) => b.id === route.bindingId)!.runnerId
  const runner = new Client({ baseUrl: admin.baseUrl, workspace: admin.workspace!, version: 'v2' })
  const lease = () =>
    runner.post<{
      job: null | {
        memories: { id: string; content: string; version: number }[]
        token: string
        run: Run
        issue: Issue
        directives: { path: string; version: number }[]
      }
    }>(`/devices/${runnerId}/lease`, { bindingId: route.bindingId, credential: route.credential })
  const root = `/bots/${bot.id}/memory`
  const save = async (visibility: string, content: string) => {
    const ref = await admin.post<{ id: string; version: number }>(root, {
      projectId: project.id,
      content,
      kind: 'fact',
      visibility,
    })
    return admin.patch<{ id: string; version: number }>(root + '/' + ref.id, {
      projectId: project.id,
      action: 'confirm',
      version: ref.version,
    })
  }
  const note = await save('bot', '已确认的项目经验')
  await save('private', '仅供本人使用')
  const item = await admin.post<Issue>('/issues', {
    projectId: project.id,
    title: '设备领取受限任务',
    assigneeId: bot.id,
  })
  const issue = await self.post<Issue>(`/issues/${item.id}/accept`, {})
  const path = `/issues/${item.id}/dispatch`
  const body = { bindingId: route.bindingId, version: issue.version }
  await assert.rejects(admin.post(path, body), { code: 'NOT_ACCEPTED' })
  assert.equal((await lease()).job, null)
  await self.post(path, body)
  const pair = await Promise.all([lease(), lease()])
  const jobs = pair.flatMap((r) => (r.job ? [r.job] : []))
  assert.equal(jobs.length, 1)
  const job = jobs[0]!
  assert.equal(job.run.issueId, item.id)
  assert.deepEqual(job.memories, [{ id: note.id, version: note.version, content: '已确认的项目经验' }])
  assert(!JSON.stringify(job.run).includes('已确认的项目经验'))
  assert(!JSON.stringify(job).includes('仅供本人使用'))
  assert(Array.isArray(job.run.data?.tools))
  assert(job.directives.some((d) => d.path === 'SOUL.md'))
  assert(!job.directives.some((d) => d.path.startsWith('knowledge/private/')))
  const api = new Client({ baseUrl: admin.baseUrl, workspace: admin.workspace!, token: job.token, version: 'v2' })
  await assert.rejects(api.get('/bots'), { code: 'RUN_SCOPE_DENIED' })
  await assert.rejects(api.post('/runs/' + item.id + '/heartbeat', {}), { code: 'RUN_SCOPE_DENIED' })
  const run = '/runs/' + job.run.id
  const proof = { credential: route.credential }
  await api.post(run + '/heartbeat', proof)
  await api.post(run + '/finish', { ...proof, summary: 'verified' })
  await assert.rejects(api.post(run + '/heartbeat', proof), { code: 'INVALID_CREDENTIAL' })
  console.log(
    JSON.stringify({ slice: 'B4', runnerId, runId: job.run.id, leases: jobs.length, scope: 'run', revoked: true }),
  )
}
