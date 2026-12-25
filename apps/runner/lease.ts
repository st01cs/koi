import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { reworkContext } from '../../packages/operations/delivery.ts'
import { runnerFiles } from '../../packages/operations/home.ts'
import { engine } from '../../packages/operations/onboarding.ts'
import { agent, report } from '../../packages/operations/routing.ts'
import { Client, type ClientOptions, issueSchema } from '../../packages/sdk/index.ts'
import { bounded } from './shared.ts'

const live = z.object({
  id: z.uuid(),
  issueId: z.uuid(),
  actorId: z.uuid(),
  status: z.literal('running'),
  revision: z.int().positive(),
  leaseUntil: z.string().refine((date) => Date.parse(date) > Date.now()),
})
export const lease = z.object({
  job: z
    .object({
      token: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/),
      issue: issueSchema,
      visual: z.boolean().optional(),
      visualDisabled: z.array(z.string()).optional(),
      rework: reworkContext.optional(),
      run: live.extend({
        data: z.object({
          runnerId: z.uuid(),
          bindingId: z.uuid(),
          background: z.boolean().optional(),
          scope: z.literal('write'),
          primaryId: z.never().optional(),
          agentId: z.uuid().optional(),
          engine,
          connectionAuth: z.enum(['apiKey', 'local']),
          customEndpoint: z.literal(false),
          model: agent.shape.model,
          mode: z.enum(['worktree', 'scratch', 'checkout']),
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
            path: z.enum(runnerFiles),
            content: z.string().max(65536),
            version: z.int().positive(),
          }),
        )
        .max(runnerFiles.length),
    })
    .nullable(),
})
export type Job = NonNullable<z.infer<typeof lease>['job']>

type Action = 'heartbeat' | 'checkpoint' | 'submit' | 'cancel' | 'finish'

export async function executeLease(
  config: ClientOptions & { deviceId: string; tools: string[]; pairCode?: string | undefined },
  local: { bindingId: string; engine: string; model: string; mode: string; timeoutSeconds: number },
  job: Job,
  credential: string,
  announce: () => Promise<unknown>,
  signal: AbortSignal,
  runEngine: (
    stop: AbortSignal,
    checkpoint: (summary: string, artifacts: string[]) => Promise<unknown>,
  ) => Promise<{ summary: string; artifacts: string[]; content?: unknown }>,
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
    data.mode !== local.mode ||
    data.engine !== local.engine ||
    data.model !== local.model ||
    data.tools.some((tool) => !config.tools.includes(tool))
  )
    throw Error('DEVICE_REFUSED')

  const api = new Client({ ...config, version: 'v2', token })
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
    const { summary, artifacts, content } = await runEngine(stop, (summary, artifacts) =>
      post('checkpoint', { summary, artifacts }),
    )
    const payload = JSON.stringify({ summary, content })
    if (
      [credential, token, config.pairCode].some(
        (value) => value && (summary.includes(value) || payload.includes(value)),
      )
    )
      throw Error('UNSAFE_RESULT')
    done.abort()
    await watchdog
    await heartbeat()
    submitting = true
    await post('submit', { summary, artifacts, revision: run.revision, content })
    stop.throwIfAborted()
    await post('finish', { status: 'succeeded', summary })
    console.log('Device run submitted and finished.')
    return true
  } catch (error) {
    done.abort()
    await watchdog
    const message = error instanceof Error ? error.message : ''
    let reason = 'EXECUTION_FAILED'
    if (submitting) reason = 'SUBMISSION_UNCERTAIN'
    else if (lost.signal.aborted) reason = 'LEASE_LOST'
    else if (signal.aborted) reason = 'DEVICE_STOPPED'
    else if (deadline.aborted) reason = 'TIMEOUT'
    else if (
      [
        'VISUAL_NOT_ENABLED',
        'UNSAFE_RESULT',
        'ADAPTER_FAILED',
        'MODEL_NETWORK',
        'PROFILE_CHANGED',
        'LOGIN_REQUIRED',
        'RESOURCE_BUSY',
      ].includes(message)
    )
      reason = message
    const summary = `Device run interrupted. ${reason}`
    // A lost submission response is not evidence that the server rejected the result.
    if (!submitting && !lost.signal.aborted) {
      if (signal.aborted) await post('cancel', { reason: 'Device stopped.' }).catch(() => {})
      else await post('finish', { status: 'failed', summary }).catch(() => {})
    }
    console.error(`${summary}. Reconcile retained work before retrying.`)
    return false
  } finally {
    clearTimeout(expiry)
  }
}
