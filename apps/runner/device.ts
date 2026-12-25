import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { agent, pair, report } from '../../packages/operations/routing.ts'
import { Client } from '../../packages/sdk/index.ts'
import { bindingFields, runAdapter, worktree } from './adapters.ts'
import { executeLease, type Job, lease } from './lease.ts'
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
          supportsRework: true,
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

async function execute(
  config: Device,
  local: z.infer<typeof binding>,
  job: Job,
  credential: string,
  root: string,
  announce: () => Promise<unknown>,
  signal: AbortSignal,
) {
  const { run, issue } = job
  if (run.data.connectionAuth !== 'apiKey') throw Error('DEVICE_REFUSED')
  await executeLease(config, local, job, credential, announce, signal, async (stop, checkpoint) => {
    const tree = await worktree(local.repository, root, run.id)
    stop.throwIfAborted()
    const artifacts = [`worktree:${tree.branch}`]
    await checkpoint('Isolated worktree ready.', artifacts)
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
        rework: job.rework,
      },
      tree,
      issue,
      stop,
    )
    return { summary, artifacts }
  })
}
