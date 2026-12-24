import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { agent, pair, report } from '../../packages/operations/routing.ts'
import { directives } from '../../packages/operations/home.ts'
import { Client, issueSchema } from '../../packages/sdk/index.ts'
import { bindingFields, runAdapter, worktree } from './adapters.ts'
import { bounded, endpoint, privatePath } from './shared.ts'

const binding = z.strictObject({
  bindingId: z.uuid(),
  repository: bindingFields.shape.repository,
  timeoutSeconds: bindingFields.shape.timeoutSeconds,
  engine: bindingFields.shape.adapter,
  mode: z.literal('worktree'),
  model: agent.shape.model.refine((value) => !value.startsWith('-')),
  modelKey: z.string().trim().min(1),
})
export const deviceSchema = endpoint.extend({
  version: z.literal('v2'),
  deviceId: z.uuid(),
  pairCode: pair.shape.pairCode.optional(),
  tools: report.shape.tools,
  bindings: z.array(binding).max(200),
})
type Device = z.infer<typeof deviceSchema>

const live = z.object({
  id: z.uuid(),
  issueId: z.uuid(),
  actorId: z.uuid(),
  status: z.literal('running'),
  revision: z.int().positive(),
  leaseUntil: z.string().refine((date) => Date.parse(date) > Date.now()),
})
const lease = z.object({
  job: z
    .object({
      token: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/),
      issue: issueSchema,
      run: live.extend({
        data: z.object({
          runnerId: z.uuid(),
          bindingId: z.uuid(),
          scope: z.literal('write'),
          primaryId: z.never().optional(),
          engine: binding.shape.engine,
          connectionAuth: z.literal('apiKey'),
          customEndpoint: z.literal(false),
          model: binding.shape.model,
          mode: binding.shape.mode,
          timeoutMinutes: agent.shape.timeoutMinutes,
          tools: report.shape.tools,
        }),
      }),
      memories: z
        .array(z.object({ id: z.uuid(), version: z.int().positive(), content: z.string().max(8192) }))
        .max(100),
      directives: z
        .array(
          z.object({
            path: z.enum(directives),
            content: z.string().max(65536),
            version: z.int().positive(),
          }),
        )
        .max(directives.length),
    })
    .nullable(),
})
type Job = NonNullable<z.infer<typeof lease>['job']>

async function pairDevice(api: Client, config: Device, root: string) {
  const file = join(root, 'credential')
  const identity = { baseUrl: api.baseUrl, workspace: config.workspace, deviceId: config.deviceId }
  try {
    await privatePath(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || !config.pairCode) throw error
    const result = await bounded(
      api.post(`/devices/${config.deviceId}/pair`, pair.parse({ pairCode: config.pairCode })),
    )
    const { credential } = z
      .object({ runnerId: z.literal(config.deviceId), credential: report.shape.credential })
      .parse(result)
    await writeFile(file, JSON.stringify({ ...identity, credential }), { flag: 'wx', mode: 0o600 })
    return credential
  }
  const saved = JSON.parse(await readFile(file, 'utf8'))
  if (
    saved.baseUrl !== identity.baseUrl ||
    saved.workspace !== identity.workspace ||
    saved.deviceId !== identity.deviceId
  )
    throw Error('DEVICE_CHANGED')
  return report.shape.credential.parse(saved.credential)
}

export async function serveDevice(config: Device, state: string, signal: AbortSignal) {
  if (signal.aborted) return
  const { baseUrl, workspace, version, deviceId, bindings, tools } = config
  const api = new Client({ baseUrl, workspace, version })
  const path = `/devices/${deviceId}`
  const root = join(state, deviceId)
  for (const dir of [state, root]) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await privatePath(dir, true)
  }
  const credential = await pairDevice(api, config, root)
  const announce = (accepting = bindings.length > 0) =>
    bounded(
      api.post(
        `${path}/report`,
        report.parse({
          credential,
          accepting,
          tools,
          isolated: true,
          slots: 1,
          os: process.platform,
          arch: process.arch,
          engines: [...new Set(bindings.map((b) => b.engine))],
          modes: ['worktree'],
          approved: accepting ? bindings.map((b) => b.bindingId) : [],
        }),
      ),
    )
  let next = 0,
    backoff = 1000
  while (!signal.aborted) {
    try {
      await announce()
      for (let count = 0; count < bindings.length && !signal.aborted; count++) {
        const local = bindings[next]!
        next = (next + 1) % bindings.length
        const { job } = lease.parse(
          await bounded(api.post(`${path}/lease`, { credential, bindingId: local.bindingId })),
        )
        if (job) {
          await execute(config, local, job, credential, root, announce, signal)
          break
        }
      }
      backoff = bindings.length ? 2500 : 30000
    } catch {
      backoff = Math.min(backoff * 2, 30000)
      if (!signal.aborted) console.error('Device request failed. Retrying.')
    }
    await delay(backoff, undefined, { signal }).catch(() => {})
  }
  await announce(false).catch(() => {})
}

type Action = 'heartbeat' | 'checkpoint' | 'submit' | 'cancel' | 'finish'
async function execute(
  config: Device,
  local: z.infer<typeof binding>,
  job: Job,
  credential: string,
  root: string,
  announce: () => Promise<unknown>,
  signal: AbortSignal,
) {
  const { run, issue, token } = job
  const { data } = run
  if (
    data.runnerId !== config.deviceId ||
    data.bindingId !== local.bindingId ||
    issue.id !== run.issueId ||
    issue.assigneeId !== run.actorId ||
    issue.assignment !== 'accepted' ||
    !issue.ready ||
    issue.revision !== run.revision ||
    data.engine !== local.engine ||
    data.model !== local.model ||
    data.tools.some((tool) => !config.tools.includes(tool))
  )
    throw Error('DEVICE_REFUSED')

  const api = new Client({ baseUrl: config.baseUrl, workspace: config.workspace, version: 'v2', token })
  const post = (action: Action, fields = {}) =>
    bounded(
      api.post(
        `/runs/${run.id}/${action}`,
        { ...fields, credential },
        action === 'heartbeat' ? undefined : `device-${run.id}-${action}`,
      ),
    )
  const lost = new AbortController()
  const deadline = AbortSignal.timeout(Math.min(local.timeoutSeconds, data.timeoutMinutes * 60) * 1000)
  const stop = AbortSignal.any([signal, deadline, lost.signal])
  const renewed = live.extend({
    id: z.literal(run.id),
    issueId: z.literal(issue.id),
    actorId: z.literal(run.actorId),
    revision: z.literal(run.revision),
    currentRevision: z.literal(run.revision),
  })
  let expiry: NodeJS.Timeout | undefined
  function renew(until: string) {
    clearTimeout(expiry)
    expiry = setTimeout(() => lost.abort(), Date.parse(until) - Date.now())
  }
  async function heartbeat() {
    stop.throwIfAborted()
    try {
      renew(renewed.parse(await post('heartbeat')).leaseUntil)
    } catch (error) {
      lost.abort()
      throw error
    }
    stop.throwIfAborted()
  }
  const done = new AbortController()
  const monitor = AbortSignal.any([stop, done.signal])
  async function watch() {
    while (!monitor.aborted) {
      await delay(8000, undefined, { signal: monitor }).catch(() => {})
      if (monitor.aborted) return
      await announce()
      await heartbeat()
    }
  }
  let watchdog: Promise<void> | undefined
  let submitting = false
  renew(run.leaseUntil)
  try {
    await heartbeat()
    watchdog = watch().catch(() => {
      if (!monitor.aborted) lost.abort()
    })
    const tree = await worktree(local.repository, root, run.id)
    stop.throwIfAborted()
    const artifacts = [`worktree:${tree.branch}`]
    await post('checkpoint', { summary: 'Isolated worktree ready.', artifacts })
    stop.throwIfAborted()
    const summary = await runAdapter(
      {
        adapter: local.engine,
        authMode: 'api-key',
        modelKey: local.modelKey,
        model: local.model,
        isolation: 'bubblewrap',
        directives: job.directives,
        memories: job.memories,
      },
      tree,
      issue,
      stop,
    )
    if ([credential, token, config.pairCode].some((value) => value && summary.includes(value)))
      throw Error('UNSAFE_RESULT')
    done.abort()
    await watchdog
    await heartbeat()
    submitting = true
    await post('submit', { summary, artifacts, revision: run.revision })
    stop.throwIfAborted()
    await post('finish', { status: 'succeeded', summary })
    console.log('Device run submitted and finished.')
  } catch {
    done.abort()
    await watchdog
    // A lost submission response is not evidence that the server rejected the result.
    if (!submitting && !lost.signal.aborted) {
      if (signal.aborted) await post('cancel', { reason: 'Device stopped.' }).catch(() => {})
      else await post('finish', { status: 'failed', summary: 'Device run interrupted.' }).catch(() => {})
    }
    console.error('Device run interrupted. Reconcile retained work before retrying.')
  } finally {
    clearTimeout(expiry)
  }
}
