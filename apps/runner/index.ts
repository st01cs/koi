import { connect } from './channel.ts'
import { randomBytes } from 'node:crypto'
import { readFile, lstat, writeFile, mkdir, realpath } from 'node:fs/promises'
import { resolve, join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { Client, ClientError, type Run, type Issue } from '../../packages/sdk/index.ts'
import { bindingFields, bindingSchema, worktree, runAdapter, type Binding } from './adapters.ts'
import { bounded, endpoint, privatePath } from './shared.ts'
import { deviceSchema, serveDevice } from './device.ts'

const configSchema = endpoint.extend({
  bindings: z.array(bindingSchema).min(1),
})
const dispatch = z.object({
  id: z.uuid(),
  runnerId: z.uuid(),
  issueId: z.uuid(),
  adapter: bindingFields.shape.adapter,
  revision: z.int(),
})
type Job = z.infer<typeof dispatch>

function prefix(b: Binding) {
  return `${new Date().toISOString()} [${b.adapter} binding=${b.bindingId.slice(-8)}]`
}

// Never print raw API errors, child process output or task text.
function failure(error: unknown) {
  if (error instanceof ClientError) {
    const code = /^[A-Z][A-Z_]{1,35}$/.test(error.code) ? ` ${error.code}` : ''
    return `HTTP ${error.status}${code}`
  }
  if (
    error instanceof Error &&
    ['WRONG_ADAPTER', 'CHANGED', 'TIMEOUT', 'ADAPTER_FAILED', 'UNSAFE_RESULT'].includes(error.message)
  )
    return error.message
  return 'ERROR'
}

async function credential(root: string) {
  const file = join(root, 'credential')
  try {
    await writeFile(file, randomBytes(32).toString('base64url'), { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  await privatePath(file)
  return z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .parse(await readFile(file, 'utf8'))
}
export async function executeJob(api: Client, b: Binding, root: string, key: string, job: Job, signal: AbortSignal) {
  const bindings = `/bindings/${b.bindingId}`
  const started = Date.now()
  let issueKey = job.issueId
  let stage = '核对任务'
  const context = () =>
    `${prefix(b)} [${issueKey} job=${job.id.slice(-8)} +${Math.floor((Date.now() - started) / 1000)}s]`
  function progress(next: string, message = next) {
    stage = next
    console.log(`${context()} ${message}`)
  }
  let run: Run | undefined
  const controller = new AbortController()
  const deadline = AbortSignal.timeout(b.timeoutSeconds * 1000)
  const stop = AbortSignal.any([controller.signal, deadline, signal])
  const report = (status: string, tree?: Awaited<ReturnType<typeof worktree>>) =>
    bounded(
      api.post(`${bindings}/report`, {
        dispatchId: job.id,
        credential: key,
        runId: run?.id,
        status,
        worktree: tree?.branch,
        base: tree?.base,
      }),
    )
  const post = <T>(path: string, body: unknown, operation: string) =>
    bounded(api.post<T>(path, body, `runner-${job.id}-${operation}`))
  let watchdog: Promise<void> | undefined
  try {
    progress('核对任务', `收到任务 dispatch=${job.id} revision=${job.revision}`)
    if (job.adapter !== b.adapter) throw Error('WRONG_ADAPTER')
    const { issue } = await bounded(api.get<{ issue: Issue }>(`/issues/${job.issueId}/context`))
    if (!issue.ready || issue.revision !== job.revision || issue.id !== job.issueId) throw Error('CHANGED')
    if (/^[A-Z][A-Z0-9_]{0,15}-\d{1,12}$/.test(issue.key)) issueKey = issue.key
    if (issue.assignment === 'pending') {
      progress('接受指派')
      await post(`/issues/${issue.id}/accept`, { version: issue.version }, 'accept')
    }
    progress('申请开工')
    run = await post<Run>(
      `/issues/${job.issueId}/start`,
      { runnerId: job.runnerId, dispatchId: job.id, scope: 'write' },
      'start',
    )
    const path = `/runs/${run.id}`
    if (run.issueId !== issue.id || run.revision !== issue.revision) throw Error('CHANGED')
    progress('上报开工', `已开工 run=${z.uuid().safeParse(run.id).data ?? 'unknown'}`)
    await report('running')
    watchdog = (async () => {
      let last = Date.now()
      while (!stop.aborted) {
        await delay(8000, undefined, { signal: stop }).catch(() => {})
        if (stop.aborted) return
        try {
          await report('running')
          await bounded(api.post(`${path}/heartbeat`, {}))
          last = Date.now()
          if (!stop.aborted) console.log(`${context()} 心跳续约成功，当前阶段：${stage}`)
        } catch (error) {
          if (stop.aborted) return
          const lost = (error instanceof ClientError && error.status < 500) || Date.now() - last > 22000
          console.error(`${context()} 心跳续约失败 ${failure(error)}，${lost ? '停止执行' : '等待重试'}`)
          if (lost) controller.abort()
        }
      }
    })()
    progress('创建独立工作树')
    const tree = await worktree(b.repository, root, run.id)
    stop.throwIfAborted()
    progress('上报工作树和检查点')
    await report('running', tree)
    await post(
      `${path}/checkpoint`,
      {
        summary: `${tree.branch} @ ${tree.base}; filesystem: ${b.isolation === 'bubblewrap' ? 'enforced' : 'advisory'}, network: advisory`,
      },
      'checkpoint',
    )
    progress('执行适配器', `检查点已上报，执行适配器 ${b.adapter}`)
    const summary = await runAdapter(b, tree, issue, stop)
    stop.throwIfAborted()
    progress('复核工作项', '适配器已返回有效结果，复核工作项')
    await report('running')
    const current = await bounded(api.get<Issue>(`/issues/${issue.id}`))
    if (!current.ready || current.revision !== issue.revision) throw Error('CHANGED')
    stop.throwIfAborted()
    progress('提交成果')
    await post(
      `${path}/submit`,
      { summary, artifacts: [`worktree:${tree.branch}`], revision: issue.revision },
      'submit',
    )
    progress('结束执行', '成果已提交，结束执行')
    await post(`${path}/finish`, { status: 'succeeded', summary }, 'finish')
    stage = '上报调度完成'
    await report('finished')
    console.log(`${context()} 执行成功，已上报完成`)
  } catch (error) {
    let reason = failure(error)
    if (deadline.aborted) reason = 'TIMEOUT'
    else if (signal.aborted) reason = 'STOPPED'
    else if (controller.signal.aborted) reason = 'HEARTBEAT_LOST'
    console.error(`${context()} 任务中断，阶段：${stage}，原因：${reason}`)
    controller.abort()
    if (run)
      await post(
        `/runs/${run.id}/finish`,
        { status: 'failed', summary: 'Runner interrupted. Retained worktree if created.' },
        'failed',
      ).catch(() => {})
    await report('failed').catch(() => {})
  } finally {
    controller.abort()
    await watchdog
  }
}
async function serve(config: z.infer<typeof configSchema>, b: Binding, state: string, signal: AbortSignal) {
  const root = join(b.home ?? state, b.bindingId)
  await mkdir(root, { recursive: true, mode: 0o700 })
  await privatePath(root, true)
  const key = await credential(root)
  const api = new Client({ baseUrl: config.baseUrl, workspace: config.workspace, token: b.token })
  const endpoint = `/bindings/${b.bindingId}`
  const poll = connect(api, b.bindingId, signal)
  let paired = !b.pairCode,
    online = false,
    backoff = 1000
  const tasks = new Set<Promise<void>>()
  while (!signal.aborted) {
    try {
      if (!paired) {
        await bounded(
          api.post(
            `${endpoint}/pair`,
            { credential: key, pairCode: b.pairCode, adapter: b.adapter },
            `pair-${b.bindingId}-${key.slice(0, 8)}`,
          ),
        )
        paired = true
      }
      const environment = [process.platform, process.arch, b.adapter, 'git', ...b.environment]
      const result = await bounded(poll({ credential: key, slots: b.slots, environment }))
      const { job } = z.object({ job: dispatch.nullable() }).parse(result)
      if (!online && !signal.aborted)
        console.log(`${prefix(b)} 已连接，等待任务 slots=${b.slots} auth=${b.authMode ?? 'api-key'}`)
      online = true
      if (job && !signal.aborted) {
        const running = executeJob(api, b, root, key, job, signal).finally(() => tasks.delete(running))
        tasks.add(running)
      }
      backoff = 2500
    } catch (error) {
      online = false
      backoff = Math.min(backoff * 2, 30000)
      if (!signal.aborted) console.error(`${prefix(b)} 连接失败 ${failure(error)}，${backoff / 1000}s 后重试`)
    }
    await delay(backoff, undefined, { signal }).catch(() => {})
  }
  await Promise.allSettled(tasks)
}
export async function prepareRunner(input: unknown, state: string) {
  const config = z.union([deviceSchema, configSchema]).parse(input)
  const { bindings } = config
  if (new Set(bindings.map((v) => v.bindingId)).size !== bindings.length) throw Error('DUPLICATE_BINDING')
  if ('version' in config) return (signal: AbortSignal) => serveDevice(config, state, signal)
  for (const binding of config.bindings) {
    if (binding.authMode !== 'local') continue
    if (bindings.length !== 1) throw Error('LOCAL_REQUIRES_SINGLE_BINDING')
    const profile = resolve(binding.codexHome)
    const info = await lstat(profile)
    if (!info.isDirectory() || info.uid !== process.getuid?.() || info.mode & 0o022) throw Error('UNSAFE_CODEX_HOME')
    const home = await realpath(profile)
    const source = await realpath(binding.repository)
    if (home === source || home.startsWith(join(source, sep))) throw Error('UNSAFE_CODEX_HOME')
    binding.codexHome = home
  }
  return async (signal: AbortSignal) => {
    await Promise.all(config.bindings.map((b) => serve(config, b, state, signal)))
  }
}
export async function main(file: string, signal: AbortSignal) {
  await privatePath(file)
  const start = await prepareRunner(JSON.parse(await readFile(file, 'utf8')), `${file}.state`)
  await start(signal)
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const controller = new AbortController()
  for (const name of ['SIGINT', 'SIGTERM']) process.once(name, () => controller.abort())
  const file = process.env.RUNNER_CONFIG
  if (!file || process.argv.includes('--help')) {
    console.log('RUNNER_CONFIG=/absolute/path/to/private.json pnpm exec tsx apps/runner/index.ts')
    if (!process.argv.includes('--help')) process.exitCode = 2
  } else
    await main(resolve(file), controller.signal).catch(() => {
      controller.abort()
      console.error('Runner could not load private config or state')
      process.exitCode = 1
    })
}
