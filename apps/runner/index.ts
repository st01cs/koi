import { connect } from './channel.ts'
import { randomBytes } from 'node:crypto'
import { readFile, lstat, writeFile, mkdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { Client, ClientError, type Run, type Issue } from '../../packages/sdk/index.ts'
import { bindingSchema, worktree, runAdapter, type Binding } from './adapters.ts'

const configSchema = z.strictObject({
  baseUrl: z.url().refine((v) => {
    const u = new URL(v)
    return (
      (u.protocol === 'https:' ||
        (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname))) &&
      u.origin === v.replace(/\/$/, '')
    )
  }),
  workspace: z.uuid(),
  bindings: z.array(bindingSchema).min(1),
})
const dispatch = z.object({
  id: z.uuid(),
  runnerId: z.uuid(),
  issueId: z.uuid(),
  adapter: bindingSchema.shape.adapter,
  revision: z.int(),
})
type Job = z.infer<typeof dispatch>
async function privatePath(file: string, directory = false) {
  const stat = await lstat(file)
  if ((directory ? !stat.isDirectory() : !stat.isFile()) || stat.mode & 0o077 || stat.uid !== process.getuid?.())
    throw Error('UNSAFE_PERMISSIONS')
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
async function bounded<T>(promise: Promise<T>) {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('TIMEOUT')), 8000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
export async function executeJob(api: Client, b: Binding, root: string, key: string, job: Job, signal: AbortSignal) {
  const bindings = `/bindings/${b.bindingId}`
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
    if (job.adapter !== b.adapter) throw Error('WRONG_ADAPTER')
    const { issue } = await bounded(api.get<{ issue: Issue }>(`/issues/${job.issueId}/context`))
    if (!issue.ready || issue.revision !== job.revision || issue.id !== job.issueId) throw Error('CHANGED')
    if (issue.assignment === 'pending') await post(`/issues/${issue.id}/accept`, { version: issue.version }, 'accept')
    run = await post<Run>(
      `/issues/${job.issueId}/start`,
      { runnerId: job.runnerId, dispatchId: job.id, scope: 'write' },
      'start',
    )
    const path = `/runs/${run.id}`
    if (run.issueId !== issue.id || run.revision !== issue.revision) throw Error('CHANGED')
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
        } catch (error) {
          if ((error instanceof ClientError && error.status < 500) || Date.now() - last > 22000) controller.abort()
        }
      }
    })()
    const tree = await worktree(b.repository, root, run.id)
    stop.throwIfAborted()
    await report('running', tree)
    await post(
      `${path}/checkpoint`,
      {
        summary: `${tree.branch} @ ${tree.base}; filesystem: ${b.isolation === 'bubblewrap' ? 'enforced' : 'advisory'}, network: advisory`,
      },
      'checkpoint',
    )
    const summary = await runAdapter(b, tree, issue, stop)
    stop.throwIfAborted()
    await report('running')
    const current = await bounded(api.get<Issue>(`/issues/${issue.id}`))
    if (!current.ready || current.revision !== issue.revision) throw Error('CHANGED')
    stop.throwIfAborted()
    await post(
      `${path}/submit`,
      { summary, artifacts: [`worktree:${tree.branch}`], revision: issue.revision },
      'submit',
    )
    await post(`${path}/finish`, { status: 'succeeded', summary }, 'finish')
    await report('finished')
  } catch {
    controller.abort()
    if (run)
      await post(
        `/runs/${run.id}/finish`,
        { status: 'failed', summary: 'Runner interrupted. Retained worktree if created.' },
        'failed',
      ).catch(() => {})
    await report('failed').catch(() => {})
    console.error('Runner job interrupted', job.id)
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
      if (job && !signal.aborted) {
        const running = executeJob(api, b, root, key, job, signal).finally(() => tasks.delete(running))
        tasks.add(running)
      }
      backoff = 2500
    } catch (error) {
      console.error('Runner connection unavailable', b.bindingId, error instanceof ClientError ? error.code : 'OFFLINE')
      backoff = Math.min(backoff * 2, 30000)
    }
    await delay(backoff, undefined, { signal }).catch(() => {})
  }
  await Promise.allSettled(tasks)
}
export async function main(file: string, signal: AbortSignal) {
  await privatePath(file)
  const config = configSchema.parse(JSON.parse(await readFile(file, 'utf8')))
  if (new Set(config.bindings.map((v) => v.bindingId)).size !== config.bindings.length) throw Error('DUPLICATE_BINDING')
  await Promise.all(config.bindings.map((b) => serve(config, b, `${file}.state`, signal)))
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
