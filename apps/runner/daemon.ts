import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { type ChatResult, chatResultSchema } from '../../packages/operations/chat.ts'
import type { Profile } from '../../packages/operations/onboarding.ts'
import { report } from '../../packages/operations/routing.ts'
import { ClientError } from '../../packages/sdk/index.ts'
import { type Assignment, accountGrant, allowsBackground, approvedProjects, assignment, selection } from './approval.ts'
import { scanHints } from './discovery.ts'
import { executeLocal, isolationAvailable } from './engine.ts'
import { executeLease, lease } from './lease.ts'
import { denied, deviceClient, directory, type Grant, type Local, LocalError, read, save, version } from './local.ts'
import { record } from './retention.ts'
import { bounded } from './shared.ts'
import { syncHome } from './workspace.ts'

const chat = selection.extend({
  id: z.uuid(),
  prompt: z.string().min(1).max(65536),
  test: z.boolean(),
  visual: z.boolean().optional(),
  visualDisabled: z.array(z.string()).default([]),
  expiresAt: z.iso.datetime(),
})
const snapshot = z.object({
  paused: z.boolean(),
  assignments: z.array(assignment).max(500),
  isolated: z.boolean(),
  lastSeen: z.iso.datetime(),
})
const home = z.object({
  agentId: z.uuid(),
  botId: z.uuid(),
  revision: z.int().nonnegative(),
  directives: lease.shape.job.unwrap().shape.directives,
})
const response = z.object({
  homes: z.array(home).max(200).default([]),
  runnerId: z.uuid(),
  scanRequested: z.boolean(),
  paused: z.boolean(),
  assignments: snapshot.shape.assignments,
  pendingBindings: z.array(z.uuid()).max(10000).optional(),
  chat: chat.nullish(),
  lastSeen: z.iso.datetime().optional(),
})
export const lastReport = (local: Local) => read(local.file('last.json'), snapshot)
const same = (a: z.infer<typeof selection>, b: z.infer<typeof selection>) =>
  a.agentId === b.agentId &&
  a.botId === b.botId &&
  a.profile === b.profile &&
  a.fingerprint === b.fingerprint &&
  a.engine === b.engine &&
  a.model === b.model

function approved(target: z.infer<typeof selection>, grants: Grant[], profiles: Profile[], isolated: boolean) {
  const ready = profiles.find(
    (p) =>
      p.status === 'ready' &&
      p.key === target.profile &&
      p.engine === target.engine &&
      p.fingerprint === target.fingerprint,
  )
  if (!ready) return
  const grant = accountGrant(target, grants)
  if (grant && (isolated || grant.trustedHost)) return grant
}

function testFailure(error: unknown, timedOut: boolean) {
  const code = error instanceof Error ? error.message : ''
  if (code === 'MODEL_NETWORK') return code
  if (timedOut) return 'TIMEOUT'
  if (['ADAPTER_FAILED', 'UNSAFE_RESULT', 'PROFILE_CHANGED', 'LOGIN_REQUIRED', 'RESOURCE_BUSY'].includes(code))
    return code
  return 'EXECUTION_FAILED'
}

function retryReason(error: unknown) {
  if (error instanceof ClientError) return `HTTP_${error.status}`
  if (error instanceof z.ZodError) return 'INVALID_PAYLOAD'
  if (error instanceof Error && error.message === 'TIMEOUT') return 'REQUEST_TIMEOUT'
  if (error instanceof TypeError && error.message === 'fetch failed') return 'NETWORK'
  return 'LOCAL_ERROR'
}

// Leave room for an in-flight heartbeat, the result report and a retry (8 seconds each).
const reportReserve = 30_000
const liveTestLimit = 60_000

export async function daemon(
  local: Local,
  signal: AbortSignal,
  { once = false, onReady }: { once?: boolean; onReady?: () => void } = {},
) {
  const device = await local.connected()
  const { baseUrl, workspace, deviceId } = device
  const api = deviceClient(device)
  const root = await directory(join(local.home, workspace, deviceId))
  const path = `/devices/${deviceId}`
  // Slow local tools must not delay the first heartbeat or advertise stale grants.
  const startup = Promise.all([isolationAvailable(), local.scan()])
  const waitForChecks = (ms: number) =>
    Promise.race([startup, delay(ms, undefined, { signal, ref: false }).catch(() => undefined)])
  let checks = await waitForChecks(1500)
  while (!checks && !signal.aborted) {
    const pending = report.parse({
      credential: device.credential,
      accepting: false,
      supportsRework: true,
      isolated: false,
      engines: [],
      tools: [],
      modes: [],
      approved: [],
      approvedAgents: [],
      backgroundAgents: [],
      slots: 1,
      runnerVersion: version,
      os: process.platform,
      arch: process.arch,
    })
    try {
      const reply = response.parse(await bounded(api.post(`${path}/report`, pending)))
      if (reply.runnerId !== deviceId) throw new LocalError('Device mismatch.')
      console.log('Runner online. Local checks still in progress. No work accepted.')
    } catch (error) {
      if (error instanceof LocalError) throw error
      if (denied(error) && !device.pending) {
        await local.disconnect()
        throw new LocalError('Device credential refused. Reconnect in settings.')
      }
      console.error('Heartbeat unavailable during discovery. Will retry.')
    }
    checks = await waitForChecks(15000)
  }
  if (!checks) return
  const isolated = checks[0]
  let cache = checks[1]
  let assignments: Assignment[] = []
  let scanRequested = false
  let lastSummary = ''
  let result: ChatResult | undefined
  let backoff = 1000
  let nextBinding = 0
  const tools = ['git']
  const homes = new Map<string, z.infer<typeof home> & { state: 'synced' | 'conflict'; checked: number }>()
  async function announce(credential: string, idle: boolean) {
    const { grants, repositories } = await local.grantsForExecution()
    const paused = !!(await local.paused())
    const allow = (a: Assignment) => approved(a, grants, cache.profiles, isolated)
    const approvedAgents: string[] = []
    const backgroundAgents: string[] = []
    const bindings = assignments.flatMap((target) => {
      const grant = allow(target)
      if (!grant) return []
      approvedAgents.push(target.agentId)
      const projects = approvedProjects(target, grant, workspace, isolated)
      if (projects.length && allowsBackground(target, grant)) backgroundAgents.push(target.agentId)
      return projects.map(({ bindingId, projectId }) => ({ bindingId, projectId, target, grant }))
    })
    const accepting = idle && !paused && !signal.aborted && approvedAgents.length > 0
    const input = report.parse({
      credential,
      accepting,
      supportsRework: true,
      paused,
      isolated,
      approvedAgents,
      homeSync: [...homes.values()]
        .filter((h) => approvedAgents.includes(h.agentId) && Date.now() - h.checked < 60000)
        .map(({ agentId, state, revision }) => ({ agentId, state, revision })),
      approved: bindings.map((b) => b.bindingId),
      backgroundAgents,
      slots: 1,
      tools,
      runnerVersion: version,
      os: process.platform,
      arch: process.arch,
      engines: [...new Set(cache.profiles.map((p) => p.engine))],
      scannedAt: cache.scannedAt,
      profiles: cache.profiles.map(({ reason, ...publicProfile }) => publicProfile),
      repositories: repositories.map((r) => r.alias),
      modes: ['scratch', 'worktree', ...(isolated && repositories.some((r) => r.directWrite) ? ['checkout'] : [])],
      ...(result && { chatResult: result }),
    })
    const sentAt = Date.now()
    const reply = response.parse(await bounded(api.post(`${path}/report`, input)))
    if (reply.runnerId !== deviceId) throw new LocalError('Device mismatch.')
    const summary =
      cache.profiles.map((p) => `${p.engine} (${p.status})`).join(', ') ||
      'No supported CLI found. Check PATH or sources.json for the Runner user.'
    const lines = [`Reported to koi: ${summary}`]
    for (const { key, reason } of cache.profiles) {
      if (reason) lines.push(`Local check: ${key} [${reason}] ${scanHints[reason]}`)
    }
    const message = lines.join('\n')
    if (message !== lastSummary) {
      console.log(message)
      lastSummary = message
    }
    result = undefined
    assignments = reply.assignments
    for (const id of homes.keys()) if (!assignments.some((a) => a.agentId === id && allow(a))) homes.delete(id)
    for (const h of reply.homes) {
      const target = assignments.find((a) => a.agentId === h.agentId && a.botId === h.botId)
      if (!target || !accepting || !isolated || !allow(target)) continue
      const state = await syncHome(root, { ...target, directives: h.directives }).then(
        () => 'synced' as const,
        () => 'conflict' as const,
      )
      homes.set(h.agentId, { ...h, state, checked: Date.now() })
    }
    scanRequested = reply.scanRequested
    await save(local.file('last.json'), {
      lastSeen: new Date().toISOString(),
      paused: reply.paused,
      assignments,
      isolated,
    })
    // Use the server clock for the lease length. Count network and Home sync time against it.
    const serverTime = reply.lastSeen ? Date.parse(reply.lastSeen) : sentAt
    const job = reply.chat && { ...reply.chat, deadline: sentAt + (Date.parse(reply.chat.expiresAt) - serverTime) }
    const pending = reply.pendingBindings && new Set(reply.pendingBindings)
    return {
      accepting: accepting && !reply.paused,
      approvedAgents,
      bindings: pending ? bindings.filter((b) => pending.has(b.bindingId)) : bindings,
      job,
    }
  }
  async function answer(
    job: z.infer<typeof chat> & { deadline: number },
    credential: string,
    allowed: boolean,
  ): Promise<ChatResult> {
    const { id } = job
    const remaining = job.deadline - Date.now() - reportReserve
    if (remaining <= 0) {
      if (job.test) console.error(`Live test not started: ${job.engine} [INSUFFICIENT_TIME]`)
      return { id, error: 'timeout' }
    }
    const timeout = AbortSignal.timeout(Math.min(remaining, job.test ? liveTestLimit : 3600000))
    const grant = approved(job, await local.grants(), cache.profiles, isolated)
    if (!isolated || !allowed || !grant || (await local.paused()) || !assignments.some((a) => same(a, job)))
      return { id, error: 'denied' }
    const synced = homes.get(job.agentId)
    if (!job.test && synced?.state !== 'synced') return { id, error: 'denied' }
    const done = new AbortController()
    const stop = AbortSignal.any([signal, timeout, done.signal])
    async function watch() {
      while (!stop.aborted) {
        await delay(5000, undefined, { signal: stop })
        await announce(credential, false)
        if (!assignments.some((a) => same(a, job)) || !approved(job, await local.grants(), cache.profiles, isolated))
          done.abort()
      }
    }
    const monitor = watch().catch(() => done.abort())
    try {
      let content: unknown
      const text = await executeLocal(
        {
          root,
          runId: id,
          botId: job.botId,
          agentId: job.agentId,
          profile: job.profile,
          fingerprint: job.fingerprint,
          engine: job.engine,
          model: job.model,
          mode: 'scratch',
          chat: job.prompt,
          test: job.test,
          ...(!job.test && synced && { directives: synced.directives }),
        },
        stop,
        await local.options(),
        job.visual
          ? {
              disabled: job.visualDisabled,
              onContent(value) {
                content = value
              },
            }
          : undefined,
      )
      stop.throwIfAborted()
      if (
        text.includes(credential) ||
        (content !== undefined && JSON.stringify(content).includes(credential)) ||
        !approved(job, await local.grants(), cache.profiles, isolated)
      )
        return { id, error: 'denied' }
      return chatResultSchema.parse({ id, text, ...(content !== undefined && { content }) })
    } catch (error) {
      if (job.test) console.error(`Live test failed: ${job.engine} [${testFailure(error, timeout.aborted)}]`)
      return { id, error: timeout.aborted ? 'timeout' : 'failed' }
    } finally {
      done.abort()
      await monitor
    }
  }
  async function tick() {
    let device = await local.connected()
    if (device.pending || Date.parse(device.validUntil) - Date.now() < 86400000) device = await local.renew(device, api)
    const { credential } = device
    const saved = await local.inventory()
    cache = !saved || scanRequested || Date.now() - Date.parse(saved.scannedAt) >= 600000 ? await local.scan() : saved
    const { job, accepting, approvedAgents, bindings } = await announce(credential, !once)
    if (job) {
      result = await answer(job, credential, accepting && approvedAgents.includes(job.agentId))
      return 0
    }
    if (scanRequested) return 250
    if (!accepting || !bindings.length || signal.aborted) return 2500
    const { bindingId, projectId, target, grant } = bindings[nextBinding++ % bindings.length]!
    // The report acknowledged the previous snapshot. Check the reply and the current local
    // grant before reserving, and again after each in-flight report or checkpoint.
    async function stillApproved() {
      const current = assignments.find((a) => same(a, target))
      if (!current || current.background !== target.background || (await local.paused())) return false
      const active = approved(current, (await local.grantsForExecution()).grants, cache.profiles, isolated)
      return (
        JSON.stringify(active) === JSON.stringify(grant) &&
        approvedProjects(current, active, workspace, isolated).some(
          (b) => b.bindingId === bindingId && b.projectId === projectId,
        )
      )
    }
    if (homes.get(target.agentId)?.state === 'conflict' || !(await stillApproved())) return 2500
    const exchange = await bounded(api.post(`${path}/lease`, { credential, bindingId })).catch((error) => {
      // A refused binding does not imply a revoked device. Reconcile on the next report.
      if (denied(error)) return { job: null }
      throw error
    })
    const { job: work } = lease.parse(exchange)
    if (!work) return 2500
    const { issue, run, directives, memories } = work
    if (
      run.actorId !== target.botId ||
      run.data.agentId !== target.agentId ||
      issue.projectId !== projectId ||
      (run.data.background === undefined && target.background !== undefined) ||
      (run.data.background && !allowsBackground(target, grant)) ||
      run.data.connectionAuth !== cache.profiles.find((p) => p.key === target.profile)?.auth ||
      !(await stillApproved())
    )
      throw Error('DEVICE_REFUSED')
    async function check() {
      if (!(await stillApproved())) throw Error('GRANT_CHANGED')
    }
    const success = await executeLease(
      { baseUrl, workspace, deviceId, tools },
      { ...target, bindingId, timeoutSeconds: 3600 },
      work,
      credential,
      async () => {
        await announce(credential, false)
        await check()
      },
      signal,
      async (stop, checkpoint) => {
        await check()
        const source = grant.repositories[0]?.source
        const artifacts = [`runner:${run.id}`]
        await checkpoint('Local execution authorized.', artifacts)
        await check()
        let content: unknown
        const summary = await executeLocal(
          {
            root,
            runId: run.id,
            agentId: target.agentId,
            botId: target.botId,
            profile: target.profile,
            engine: target.engine,
            model: target.model,
            fingerprint: target.fingerprint,
            mode: target.mode,
            issue,
            rework: work.rework,
            directives,
            memories,
            ...(!isolated && { isolation: 'trusted-host' as const }),
            ...(target.mode !== 'scratch' &&
              source && {
                repository: source.path,
                directWrite: target.mode === 'checkout' && source.directWrite,
                ...(source.baseline && { baseline: source.baseline }),
                ...(source.snapshot && { snapshot: source.snapshot }),
              }),
          },
          stop,
          await local.options(),
          work.visual
            ? {
                disabled: work.visualDisabled ?? [],
                onContent(value) {
                  content = value
                },
              }
            : undefined,
        )
        await check()
        return { summary, artifacts, content }
      },
    )
    await record(root, run.id, success)
    return 0
  }
  while (!signal.aborted) {
    try {
      backoff = await tick()
      if (once) return
      onReady?.()
      onReady = undefined
    } catch (error) {
      if (denied(error)) {
        await local.disconnect()
        throw new LocalError('Device credential refused. Reconnect in settings.')
      }
      if (once || error instanceof LocalError) throw error
      backoff = Math.min(30000, Math.max(1000, backoff * 2))
      if (!signal.aborted)
        console.error(`Runner unavailable [${retryReason(error)}]. Retrying${result ? ' result report' : ''}.`)
    }
    await delay(backoff, undefined, { signal }).catch(() => {})
  }
  const final = await local.connected()
  await announce(final.credential, false).catch(() => {})
}
