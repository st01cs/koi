import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { Client, ClientError } from '../../packages/sdk/index.ts'
import { bindingSchema, runAdapter } from './adapters.ts'
import { executeJob } from './index.ts'

vi.mock('./adapters.ts', async (original) => ({
  ...(await original<typeof import('./adapters.ts')>()),
  worktree: async () => ({ branch: 'runner/test', base: 'a'.repeat(40) }),
  runAdapter: vi.fn(),
}))

afterEach(() => vi.restoreAllMocks())

function fixture() {
  const api = new Client()
  const modelKey = randomUUID()
  const b = bindingSchema.parse({
    bindingId: randomUUID(),
    adapter: 'codex',
    repository: '/private/source',
    token: randomUUID(),
    modelKey,
  })
  const credential = randomUUID()
  const job = { id: randomUUID(), runnerId: randomUUID(), issueId: randomUUID(), adapter: b.adapter, revision: 1 }
  const run = { id: randomUUID(), issueId: job.issueId, revision: 1 }
  const issue = {
    id: job.issueId,
    key: 'AUT-1',
    title: 'private task',
    ready: true,
    assignment: 'pending',
    revision: 1,
  }
  vi.spyOn(api, 'get').mockResolvedValueOnce({ issue }).mockResolvedValue(issue)
  const post = vi.spyOn(api, 'post').mockResolvedValue(run)
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const output = () => [...log.mock.calls, ...error.mock.calls].flat().join('\n')
  const controller = new AbortController()
  const execute = () => executeJob(api, b, '/private/state', credential, job, controller.signal)
  return { b, modelKey, credential, job, run, issue, controller, post, error, output, execute }
}

it('logs ordered lifecycle milestones without task content, credentials or adapter output', async () => {
  const f = fixture()
  vi.mocked(runAdapter).mockResolvedValueOnce('private result')
  await f.execute()
  expect(f.output()).toMatch(/收到任务.*接受指派.*已开工.*工作树.*检查点.*执行适配器.*提交成果.*执行成功/s)
  for (const id of [f.job.id, f.issue.key, f.run.id]) expect(f.output()).toContain(id)
  for (const value of [f.b.token, f.modelKey, f.credential, f.issue.title, 'private result', '/private/'])
    expect(f.output()).not.toContain(value)
  expect(f.error).not.toHaveBeenCalled()
})

it('reports the failed stage without logging untrusted keys, errors or a false success', async () => {
  const f = fixture()
  f.issue.key = `AUT-1\n${f.b.token}`
  vi.mocked(runAdapter).mockRejectedValueOnce(new Error(f.credential))
  await f.execute()
  expect(f.error).toHaveBeenCalledOnce()
  expect(f.output()).toContain('任务中断，阶段：执行适配器')
  expect(f.output()).not.toMatch(/提交成果|执行成功/)
  for (const value of [f.b.token, f.credential]) expect(f.output()).not.toContain(value)
})

it('distinguishes a local stop from adapter failure and does not print the abort reason', async () => {
  const f = fixture()
  vi.mocked(runAdapter).mockImplementationOnce(async () => {
    f.controller.abort(new Error(f.credential))
    throw Error('ADAPTER_FAILED')
  })
  await f.execute()
  expect(f.output()).toContain('STOPPED')
  expect(f.output()).not.toContain(f.credential)
  expect(f.output()).not.toMatch(/ADAPTER_FAILED|执行成功/)
})

it('reports a rejected assignment without disclosing the server response', async () => {
  const f = fixture()
  f.post.mockRejectedValueOnce(new ClientError(403, f.b.token, f.credential))
  await f.execute()
  expect(f.output()).toMatch(/接受指派.*403/s)
  expect(f.output()).not.toContain('已开工')
  for (const value of [f.b.token, f.credential]) expect(f.output()).not.toContain(value)
})
