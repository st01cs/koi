import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { product } from '../../packages/contracts/index.ts'
import { type ChatResult, chatResultSchema } from '../../packages/operations/chat.ts'
import { type backgroundBlock, report } from '../../packages/operations/routing.ts'
import { type Assignment, assignment, requestedProjects, selection } from './approval.ts'
import { type Accounts, accountAction, linkId } from './desktop-accounts.ts'
import { desktopCatalog } from './desktop-catalog.ts'
import type { desktopCore } from './desktop-core.ts'
import { deliveryKey, openDelivery, sealDelivery } from './desktop-delivery.ts'
import type { Repositories, Share } from './desktop-repositories.ts'
import { answer, describeTools, type Installation, identity, selectedModel, validate } from './desktop-runtime-tools.ts'
import type { DesktopConnection, DesktopStore } from './desktop-store.ts'
import { desktopTransport } from './desktop-tls.ts'
import { publication } from './desktop-workspace-home.ts'
import { isolationAvailable } from './engine-sandbox.ts'
import { executeLease, lease } from './lease.ts'
import type { LocalPermission, LocalScope } from './local-policy.ts'
import { syncHome } from './workspace.ts'

const permission = z.enum(['device', 'tool', 'account', 'model', 'read', 'isolatedWrite', 'command', 'network'])
const permissions = permission.options
const command = z.union([
  z.strictObject({
    action: z.literal('discardHeld'),
    id: z.uuid(),
    receipt: z.enum(['failed', 'expired', 'detached']),
  }),
  z.strictObject({ action: z.enum(['status', 'scan', 'refresh']) }),
  z.strictObject({ action: z.enum(['deny', 'revoke', 'request', 'cancel', 'approveBackground']), id: z.uuid() }),
  z.strictObject({
    action: z.literal('approve'),
    initialLimit: z.int().min(1).max(10000).optional(),
    id: z.uuid(),
    minutes: z.int().min(1).max(1440),
    permissions: z.array(z.enum([...permissions, 'work', 'background'])).nonempty(),
  }),
])
const home = z.object({
  agentId: z.uuid(),
  botId: z.uuid(),
  revision: z.int().nonnegative(),
  directives: lease.shape.job.unwrap().shape.directives,
})
const chat = selection.extend({
  id: z.uuid(),
  prompt: z.string().min(1).max(65536),
  test: z.boolean(),
  expiresAt: z.iso.datetime(),
})
const personalCommand = z.strictObject({
  action: z.literal('personal'),
  baseUrl: z.string(),
  workspace: z.uuid(),
  deviceId: z.uuid(),
  change: z
    .discriminatedUnion('type', [
      z.strictObject({
        type: z.literal('enable'),
        tool: z.uuid(),
        work: z.boolean(),
        background: z.boolean(),
        limit: z.int().min(0).max(10000),
      }),
      z.strictObject({ type: z.literal('revoke'), id: z.uuid() }),
    ])
    .optional(),
})
const connectionKey = (c: DesktopConnection) =>
  identity(c.baseUrl, c.workspace, c.deviceId, c.ownerId, c.purpose, c.secretRef)
const toolKey = (c: DesktopConnection, t: Installation) =>
  identity(
    connectionKey(c),
    t.profile.key,
    t.profile.engine,
    t.profile.fingerprint,
    t.accountId,
    t.profile.model ?? 'local',
  )
const response = z.object({
  personalAgents: z.record(z.uuid(), z.iso.datetime()).optional(),
  supportsBackgroundBlocks: z.boolean().optional(),
  chatReceipt: z.object({ id: z.uuid(), status: z.enum(['passed', 'failed', 'expired']) }).optional(),
  pendingBindings: z.array(z.uuid()).max(10000).default([]),
  runnerId: z.uuid(),
  paused: z.boolean(),
  scanRequested: z.boolean(),
  lastSeen: z.iso.datetime(),
  assignments: z.array(assignment).max(500),
  homes: z.array(home).max(200).default([]),
  chat: chat.nullish(),
})
type Options = {
  root: string
  shares?: Promise<Repositories | null>
  locations?: readonly string[]
  accounts?: Accounts
  store: DesktopStore
  core: ReturnType<typeof desktopCore>
  enabled: (connection?: DesktopConnection) => boolean
  authenticate?: (action: string) => Promise<boolean>
  canStart?: () => boolean
  pairing: { withCredential: <T>(connection: DesktopConnection, use: (credential: string) => Promise<T>) => Promise<T> }
}
type BackgroundBlock = z.infer<typeof backgroundBlock>
type Target = {
  reported?: BackgroundBlock['reason'] | 'eligible' | undefined
  share?: Share | undefined
  assignment: Assignment
  scope: LocalScope
  approval: string
  tool: Installation
  home?: z.infer<typeof home>
}
type Device = {
  supportsBackgroundBlocks?: boolean
  connection: DesktopConnection
  verifiedAt?: number
  targets: Target[]
  state: 'offline' | 'online' | 'paused'
  pending?: { result: ChatResult; epoch: string; approval: string; expires: number }
}
const history = z.array(z.object({ id: z.uuid(), started: z.int(), state: z.string(), receipt: z.string().nullish() }))

export function createRuntime({
  root,
  locations,
  shares,
  accounts,
  store,
  core,
  pairing,
  enabled,
  authenticate,
  canStart = () => true,
}: Options) {
  const send = desktopTransport(store)
  let repositories: Repositories | null | undefined
  const { policy } = core
  const stop = new AbortController()
  const devices = new Map<string, Device>()
  const registry = desktopCatalog(root, locations, accounts, (path) =>
    [...devices.values()].flatMap((d) =>
      d.targets.filter((t) => t.tool.pin.path === path).map((t) => t.assignment.name ?? t.assignment.agentId),
    ),
  )
  let editing = false
  let tools: Installation[] = [],
    scanned = 0,
    isolated = false
  let scanRequested = false
  let lastIntake: string | undefined
  let polling: Promise<void> | undefined
  type Activity = { at: number; stream: 'prepare' | 'spawn' | 'stdout' | 'stderr' | 'exit'; bytes: number }
  let running:
    | { id: string; device: Device; approval: string; activity: Activity[]; started: number; done: Promise<void> }
    | undefined
  const available = () => !stop.signal.aborted && enabled()
  const paired = (c: DesktopConnection) =>
    !stop.signal.aborted && store.connections().some((row) => JSON.stringify(row) === JSON.stringify(c))
  const connected = (c: DesktopConnection) => enabled() && enabled(c) && paired(c)
  const workRoot = (c: DesktopConnection) => join(root, 'desktop-chat', identity(c.baseUrl, c.workspace, c.deviceId))
  const visible = (c: DesktopConnection, inventory = tools) =>
    inventory.filter((t) => !t.account || t.account.connection === linkId(c))
  function projects(a: Assignment, workspace: string) {
    if (
      (a.projectScope?.type !== 'selected' && a.projectScope?.type !== 'workspace') ||
      !((a.mode === 'scratch' && !a.repository) || (a.mode === 'worktree' && a.repository && a.engine === 'codex'))
    )
      return []
    return requestedProjects(a, workspace) ?? []
  }
  function wanted(a: Assignment, workspace: string): LocalPermission[] {
    const list: LocalPermission[] = [...permissions]
    if (projects(a, workspace).length) {
      list.push('work')
      if (a.background) list.push('background')
    }
    return list
  }
  function targetFor(d: Device, a: Assignment, created: number): Target | undefined {
    const c = d.connection
    const tool = visible(c).find(
      ({ profile: p }) =>
        p.key === a.profile && p.engine === a.engine && p.fingerprint === a.fingerprint && p.status === 'ready',
    )
    if (!tool || !selectedModel(tool, a.model)) return
    const share = a.mode === 'worktree' ? repositories?.list(c).find((s) => s.alias === a.repository) : undefined
    if (a.mode === 'worktree' && !share) return
    const scope: LocalScope = {
      serviceId: c.deviceId,
      spaceId: c.workspace,
      botId: a.botId,
      agentId: a.agentId,
      profileId: identity(a.profile),
      accountId: tool.accountId,
      projectId: null,
      directoryId: share?.id ?? null,
      basisId: identity(
        'chat-v1',
        c.baseUrl,
        c.deviceId,
        c.workspace,
        c.ownerId,
        c.purpose,
        c.secretRef,
        a,
        share?.generation,
      ),
    }
    const old = d.targets.find((t) => t.scope.basisId === scope.basisId && t.scope.accountId === scope.accountId)
    const eligible =
      c.purpose === 'personal' &&
      isolated &&
      a.mode === 'scratch' &&
      !a.repository &&
      selectedModel(tool, a.model) === (tool.profile.model ?? 'local') &&
      Number.isFinite(created) &&
      requestedProjects(a, c.workspace) !== undefined &&
      (!a.background || projects(a, c.workspace).length > 0)
    if (old) {
      if (!eligible && policy.inherited(old.approval)) policy.close(old.approval, 'revoked')
      return old
    }
    const requested = wanted(a, c.workspace)
    const previous = policy
      .inspect()
      .requests.findLast(
        (r) =>
          r.scope.basisId === scope.basisId &&
          r.scope.accountId === scope.accountId &&
          requested.every((p) => r.permissions.includes(p)),
      )
    if (!eligible && previous?.inheritedFrom) policy.close(previous.id, 'revoked')
    return {
      assignment: a,
      share,
      tool,
      scope,
      approval:
        previous?.id ??
        policy.submit(
          scope,
          requested,
          scope.basisId,
          eligible ? { connection: connectionKey(c), tool: toolKey(c, tool), created } : undefined,
        ),
    }
  }
  function allowed(t: Target, epoch: string, id: string, phase: 'start' | 'continue') {
    return (
      (!t.share ||
        store.connections().some((c) => repositories?.list(c).some((s) => s.generation === t.share?.generation))) &&
      isolated &&
      tools.some((tool) => tool.profile.fingerprint === t.assignment.fingerprint) &&
      policy.allows(t.approval, t.scope, permissions, id, epoch, phase)
    )
  }
  function cancel(d: Device) {
    if (running?.device === d) core.cancel(running.id)
  }
  function launch(d: Device, t: Target, job: z.infer<typeof chat>, epoch: string, expires: number, key: Buffer) {
    const { id } = job
    const deadline = Math.min(expires - 30000, Date.now() + (job.test ? 60000 : 3600000))
    const started = Date.now()
    const activity: Activity[] = [{ at: started, stream: 'prepare', bytes: 0 }]
    const done = core
      .execute(
        { id, scope: t.scope, approval: t.approval, permissions, deadline },
        async (signal) => {
          if (!canStart() || !connected(d.connection)) throw Error('DISABLED')
          const text = await answer(
            t.tool,
            {
              ...selection.parse(job),
              root: workRoot(d.connection),
              runId: id,
              mode: 'scratch',
              chat: job.prompt,
              test: job.test,
              ...(!job.test && t.home && { directives: t.home.directives }),
            },
            signal,
            () =>
              canStart() &&
              connected(d.connection) &&
              d.state === 'online' &&
              d.targets.includes(t) &&
              deadline > Date.now() &&
              allowed(t, epoch, id, 'start'),
            (stream, bytes) => {
              const at = Date.now(),
                last = activity.at(-1)
              if (last && last.stream === stream && at - last.at < 500) {
                last.bytes += bytes
                last.at = at
              } else activity.push({ at, stream, bytes })
              if (activity.length > 100) activity.shift()
            },
            undefined,
            (pid) => store.trackGroup(id, pid),
          )
          if (!connected(d.connection)) throw Error('DISABLED')
          return chatResultSchema.parse({ id, text })
        },
        (result) => ({
          destination: d.connection.secretRef,
          body: sealDelivery(key, { result, epoch, expires, approval: t.approval }),
        }),
      )
      .catch((e): ChatResult => {
        const timeout = Date.now() >= deadline
        const reason =
          e?.message === 'RUNTIME_CHANGED'
            ? 'runtime'
            : e?.message === 'MODEL_NETWORK'
              ? 'network'
              : timeout
                ? 'timeout'
                : ['TOOL_CHANGED', 'PROFILE_CHANGED'].includes(e?.message)
                  ? 'changed'
                  : e?.message === 'UNSAFE_RESULT'
                    ? 'response'
                    : e?.message === 'ADAPTER_FAILED'
                      ? 'startup'
                      : e?.message === 'DENIED'
                        ? 'denied'
                        : 'failed'
        return { id, error: timeout ? 'timeout' : 'failed', ...(job.test && { reason }) }
      })
      .then((result) => {
        d.pending = { result, epoch, expires, approval: t.approval }
        running = undefined
      })
    running = { id, device: d, approval: t.approval, done, activity, started }
  }
  async function heartbeat(d: Device, intake: boolean) {
    const c = d.connection
    if (!connected(c)) return
    await pairing.withCredential(c, async (credential) => {
      if (!connected(c)) return
      const saved = store.waiting(c.secretRef)
      if (saved && !saved.held && !d.pending && d.state === 'online')
        d.pending = openDelivery(deliveryKey(credential, c.secretRef), saved)
      const pending = d.pending
      if (pending && 'text' in pending.result) {
        const target = d.targets.find((t) => t.approval === pending.approval)
        if (target)
          try {
            await validate(target.tool)
          } catch {
            scanRequested = true
            pending.result = { id: pending.result.id, error: 'denied' }
          }
        if (!connected(c)) return
      }
      const { epoch, mode } = policy.inspect()
      const admitted = d.targets
        .filter((t) => allowed(t, epoch, t.scope.basisId, 'start') && core.foregroundEligible(t.scope))
        .slice(0, 200)
      const bindings = admitted.flatMap((t) =>
        policy.allows(t.approval, t.scope, ['work'], t.scope.basisId, epoch, 'start')
          ? projects(t.assignment, c.workspace).map((b) => ({ ...b, t }))
          : [],
      )
      const backgroundBlocks: BackgroundBlock[] = []
      const background = admitted.filter((t) => {
        if (!t.assignment.background) return false
        // A running lease may consume the last start. Keep its grant while refusing new work.
        if (core.continuingBackground(t.approval)) return true
        const permitted = policy.allows(t.approval, t.scope, ['work', 'background'], t.scope.basisId, epoch, 'start')
        const reason = permitted ? core.backgroundStatus(t.scope).reason : 'BACKGROUND_PERMISSION_REQUIRED'
        if (!reason) return true
        backgroundBlocks.push({ agentId: t.assignment.agentId, reason })
        return false
      })
      const accepting =
        intake && !core.activeCount && !saved && canStart() && !running && !pending && admitted.length > 0
      let result = pending?.result
      if (pending && 'text' in pending.result) {
        const t = d.targets.find((t) => t.approval === pending.approval)
        if (
          !t ||
          pending.expires <= Date.now() ||
          pending.result.text.includes(credential) ||
          !allowed(t, pending.epoch, pending.result.id, 'continue')
        )
          result = { id: pending.result.id, error: 'denied' }
      }
      const input = report.parse({
        credential,
        accepting,
        paused: mode !== 'ready',
        isolated,
        approvedAgents: admitted.map((t) => t.assignment.agentId),
        ...(d.supportsBackgroundBlocks && backgroundBlocks.length && { backgroundBlocks }),
        backgroundAgents: background.map((t) => t.assignment.agentId),
        approved: bindings.map((b) => b.bindingId),
        slots: 1,
        tools: [],
        os: process.platform,
        arch: process.arch,
        engines: [...new Set(visible(c).map((t) => t.profile.engine))],
        modes: repositories?.list(c).length ? ['scratch', 'worktree'] : ['scratch'],
        repositories: repositories?.list(c).map((s) => s.alias) ?? [],
        profiles: visible(c).map((t) => t.profile),
        scannedAt: new Date(scanned).toISOString(),
        homeSync: admitted.flatMap((t) =>
          t.home ? [{ agentId: t.assignment.agentId, revision: t.home.revision, state: 'synced' }] : [],
        ),
        ...(result && { chatResult: result }),
      })
      const start = Date.now()
      const res = await send(`${c.baseUrl}${product.apiV2}/devices/${c.deviceId}/report`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(8000)]),
        headers: {
          'Content-Type': 'application/json',
          'X-Koi-Api-Version': 'v2',
          'X-Koi-Identity-Model': 'bot',
          'X-Workspace-Id': c.workspace,
        },
        body: JSON.stringify(input),
      })
      if (!res.ok) {
        if (res.status === 400 || res.status === 422) d.supportsBackgroundBlocks = false
        throw Error('REPORT_FAILED')
      }
      const reply = response.parse(await res.json())
      if (
        !connected(c) ||
        reply.runnerId !== c.deviceId ||
        new Set(reply.assignments.map((a) => a.agentId)).size !== reply.assignments.length
      )
        throw Error('DEVICE_CHANGED')
      d.supportsBackgroundBlocks = reply.supportsBackgroundBlocks === true
      for (const t of d.targets) {
        t.reported = background.includes(t)
          ? 'eligible'
          : backgroundBlocks.find((b) => b.agentId === t.assignment.agentId)?.reason
      }
      if (pending && !saved) delete d.pending
      else if (pending && reply.chatReceipt?.id === pending.result.id) {
        store.settle(c.secretRef, pending.result.id, reply.chatReceipt.status)
        delete d.pending
      }
      if (reply.scanRequested) scanRequested = true
      d.verifiedAt = start
      d.state = reply.paused ? 'paused' : 'online'
      const next = reply.assignments.flatMap((a) => {
        // Use server age, not absolute clocks. Request start is a conservative lower bound.
        const age = Date.parse(reply.lastSeen) - Date.parse(reply.personalAgents?.[a.agentId] ?? '')
        return targetFor(d, a, age >= 0 ? start - age : Number.NaN) ?? []
      })
      for (const old of d.targets)
        if (!next.includes(old)) {
          if (!policy.close(old.approval, 'withdrawn')) policy.close(old.approval, 'revoked')
        }
      d.targets = next
      if (running?.device === d && (reply.paused || !d.targets.some((t) => t.approval === running?.approval))) cancel(d)
      for (const h of reply.homes) {
        const t = d.targets.find((t) => t.assignment.agentId === h.agentId && t.assignment.botId === h.botId)
        if (t) delete t.home
        if (
          !t ||
          !admitted.includes(t) ||
          !accepting ||
          !canStart() ||
          reply.paused ||
          !connected(c) ||
          !allowed(t, epoch, t.scope.basisId, 'start')
        )
          continue
        await syncHome(workRoot(c), { ...t.assignment, directives: h.directives })
        t.home = h
      }
      const job = reply.chat
      if (!job) {
        if (!accepting || reply.paused || !canStart() || !connected(c) || !reply.pendingBindings.length) return
        const binding = bindings.find(
          (b) => reply.pendingBindings.includes(b.bindingId) && d.targets.includes(b.t) && b.t.home,
        )
        if (!binding) return
        const { t, bindingId, projectId } = binding
        const a = t.assignment
        const valid = (id: string, phase: 'start' | 'continue', required: LocalPermission[]) =>
          connected(c) &&
          d.state === 'online' &&
          d.targets.includes(t) &&
          allowed(t, epoch, id, phase) &&
          policy.allows(t.approval, t.scope, required, id, epoch, phase)
        await validate(t.tool)
        if (!canStart() || !valid(t.scope.basisId, 'start', ['work']) || !core.foregroundEligible(t.scope)) return
        const leased = await send(`${c.baseUrl}${product.apiV2}/devices/${c.deviceId}/lease`, {
          method: 'POST',
          redirect: 'error',
          headers: { 'Content-Type': 'application/json', 'X-Workspace-Id': c.workspace },
          signal: AbortSignal.any([stop.signal, AbortSignal.timeout(8000)]),
          body: JSON.stringify({ bindingId, credential }),
        })
        if (!leased.ok) throw Error('LEASE_DENIED')
        const { job: work } = lease.parse(await leased.json())
        if (!work) return
        const { run, issue } = work
        const { id, data } = run
        const required: LocalPermission[] = [...permissions, 'work']
        if (data.background) required.push('background')
        if (
          running ||
          !canStart() ||
          !valid(id, 'start', required) ||
          run.actorId !== a.botId ||
          data.agentId !== a.agentId ||
          issue.projectId !== projectId ||
          data.connectionAuth !== 'apiKey' ||
          data.background === undefined ||
          (data.background && !background.includes(t)) ||
          data.mode !== a.mode
        )
          throw Error('WORK_REFUSED')
        const started = Date.now()
        const activity: Activity[] = [{ at: started, stream: 'prepare', bytes: 0 }]
        const done = core
          .execute(
            { id, scope: t.scope, permissions: required, approval: t.approval, deadline: started + 3600000 },
            async (signal) => {
              const check = async () => {
                if (!valid(id, 'continue', required)) throw Error('REVOKED')
              }
              const success = await executeLease(
                { deviceId: c.deviceId, baseUrl: c.baseUrl, workspace: c.workspace, tools: [], transport: send },
                { ...a, bindingId, timeoutSeconds: 3600 },
                work,
                credential,
                check,
                signal,
                async (signal, checkpoint) => {
                  await check()
                  const artifacts = [`runner:${id}`]
                  await checkpoint('Local execution authorized.', artifacts)
                  await check()
                  const tree = t.share ? await repositories!.prepare(c, t.share, id) : undefined
                  await check()
                  let content: unknown
                  const summary = await answer(
                    t.tool,
                    {
                      ...selection.parse(a),
                      root: workRoot(c),
                      runId: id,
                      mode: 'scratch',
                      issue,
                      directives: work.directives,
                      memories: work.memories,
                      rework: work.rework,
                      visual: work.visual
                        ? {
                            disabled: work.visualDisabled ?? [],
                            onContent(value) {
                              content = value
                            },
                          }
                        : undefined,
                    },
                    signal,
                    () => canStart() && valid(id, 'start', required),
                    (stream, bytes) => {
                      activity.push({ at: Date.now(), stream, bytes })
                      if (activity.length > 100) activity.shift()
                    },
                    tree?.cwd,
                    (pid) => store.trackGroup(id, pid),
                  )
                  await check()
                  if (tree) {
                    const diff = await tree.finish(true)
                    artifacts.push(`workspace:${tree.id}`, `diff:${diff.digest}`)
                  }
                  await check()
                  return { summary, artifacts, content }
                },
              )
              if (!success) throw Error('WORK_INCOMPLETE')
            },
          )
          .catch(() => {})
          .finally(() => {
            running = undefined
          })
        running = { id, device: d, approval: t.approval, activity, started, done }
        return
      }
      const expires = start + Date.parse(job.expiresAt) - Date.parse(reply.lastSeen)
      const t = d.targets.find(
        (t) => JSON.stringify(selection.parse(t.assignment)) === JSON.stringify(selection.parse(job)),
      )
      if (
        !accepting ||
        !canStart() ||
        running ||
        reply.paused ||
        !t ||
        !admitted.includes(t) ||
        (!job.test && !t.home) ||
        !allowed(t, epoch, job.id, 'start') ||
        !connected(c)
      ) {
        d.pending = { result: { id: job.id, error: 'denied' }, epoch, expires, approval: '' }
        return
      }
      try {
        await validate(t.tool)
      } catch (error) {
        scanRequested = true
        const reason = error instanceof Error && error.message === 'RUNTIME_CHANGED' ? 'runtime' : 'changed'
        d.pending = {
          result: { id: job.id, error: 'denied', ...(job.test && { reason }) },
          epoch,
          expires,
          approval: '',
        }
        return
      }
      if (running || !canStart() || !connected(c) || !allowed(t, epoch, job.id, 'start')) {
        d.pending = { result: { id: job.id, error: 'denied' }, epoch, expires, approval: '' }
        return
      }
      launch(d, t, job, epoch, expires, deliveryKey(credential, c.secretRef))
    })
  }
  async function tick(force: boolean) {
    if (!available()) return
    repositories = await shares
    const saved = store.connections()
    const connections = saved.filter((c) => enabled(c))
    for (const [key, d] of devices)
      if (!connected(d.connection)) {
        cancel(d)
        if (!saved.some((row) => row.secretRef === key)) {
          for (const t of d.targets) {
            if (!policy.close(t.approval, 'withdrawn')) policy.close(t.approval, 'revoked')
          }
        }
        devices.delete(key)
      }
    store.inspectGroups()
    if (!connections.length && !force) return
    if (force || scanRequested || Date.now() - scanned > 600000) {
      const { ready, bindings, defaults } = await registry()
      const inventory = await describeTools(accounts, ready, bindings, defaults)
      if (!available()) return
      isolated = await isolationAvailable()
      scanRequested = false
      tools = inventory
      scanned = Date.now()
    }
    // A report can lease a paid job. Reserve the sole slot for one connection before any I/O.
    let intake: string | undefined
    if (!running && canStart() && !store.history().some((row) => row.state === 'unknown')) {
      const { epoch } = policy.inspect()
      const start = connections.findIndex((c) => c.secretRef === lastIntake) + 1
      for (let offset = 0; offset < connections.length; offset++) {
        const c = connections[(start + offset) % connections.length]!
        const d = devices.get(c.secretRef)
        if (
          !d ||
          d.pending ||
          d.state === 'paused' ||
          !d.targets.some((t) => allowed(t, epoch, t.scope.basisId, 'start'))
        )
          continue
        intake = c.secretRef
        lastIntake = intake
        break
      }
    }
    await Promise.all(
      connections.map(async (c) => {
        if (!connected(c)) return
        const d: Device = devices.get(c.secretRef) ?? { connection: c, state: 'offline', targets: [] }
        devices.set(c.secretRef, d)
        try {
          await heartbeat(d, c.secretRef === intake)
        } catch {
          d.state = 'offline'
          cancel(d)
        }
      }),
    )
  }
  function poll(force = false) {
    if (editing) return Promise.resolve()
    polling ??= tick(force).finally(() => {
      polling = undefined
    })
    return polling
  }
  const timer = setInterval(() => {
    try {
      if (available())
        void poll().catch(() => {
          if (running) core.cancel(running.id)
        })
      else if (running) core.cancel(running.id)
    } catch {
      if (running) core.cancel(running.id)
    }
  }, 4000)
  timer.unref()
  function view() {
    const { requests } = policy.inspect()
    const agents = [...devices.values()]
      .filter((d) => connected(d.connection))
      .flatMap((d) =>
        d.targets.map(({ assignment: a, approval, scope, share, tool, reported }) => ({
          id: approval,
          alias: d.connection.alias,
          state: d.state,
          agentId: a.agentId,
          name: a.name ?? a.agentId,
          bot: a.botName ?? a.botId,
          model: a.model,
          selectedModel: selectedModel(tool, a.model),
          engine: a.engine,
          profile: a.profile,
          account: scope.accountId,
          background: a.background
            ? {
                ...core.backgroundStatus(scope),
                reported: d.state === 'online' ? reported : undefined,
                platform: a.dailyRuns,
              }
            : undefined,
          repository: share && { alias: share.alias, base: share.base },
          projects: projects(a, d.connection.workspace).map((b) => b.projectKey),
          bindings: projects(a, d.connection.workspace),
        })),
      )
    return {
      enabled: available(),
      accounts: accounts?.list().map(({ accountId: _, ...a }) => a) ?? [],
      links: accounts?.links() ?? [],
      isolated,
      agents,
      profiles: available()
        ? tools.map(({ profile, keyEnv }) => ({ key: profile.key, name: profile.name, status: profile.status, keyEnv }))
        : [],
      devices: [...devices.values()]
        .filter((d) => connected(d.connection))
        .map((d) => ({
          id: identity(d.connection.baseUrl, d.connection.workspace),
          alias: d.connection.alias,
          state: d.state,
        })),
      requests: requests
        .slice()
        .reverse()
        .map(({ id, scope, decision, permissions }) => ({
          id,
          agentId: scope.agentId,
          status: decision.status,
          permissions: decision.status === 'approved' ? decision.grant.permissions : permissions,
          expires: decision.status === 'approved' ? decision.grant.expiresAt : null,
        })),
      history: history.parse(store.history()),
      running: running && {
        id: running.id,
        approval: running.approval,
        started: running.started,
        activity: structuredClone(running.activity),
      },
    }
  }
  async function catalog(input: unknown) {
    if (
      !input ||
      typeof input !== 'object' ||
      !('action' in input) ||
      !['catalog', 'addTool', 'removeTool', 'preferTool', 'bindTool', 'setRuntime', 'checkTool', 'repairTool'].includes(
        String(input.action),
      )
    )
      return
    if (input.action === 'catalog') return (await registry()).catalog
    if (editing || running) return (await registry(input, true)).catalog
    editing = true
    try {
      await polling
      const result = await registry(input, !!running || stop.signal.aborted)
      if (!result.catalog.problem || input.action === 'checkTool') {
        tools = []
        scanRequested = true
      }
      return result.catalog
    } finally {
      editing = false
    }
  }
  async function handle(input: unknown) {
    if (accounts && accountAction.safeParse(input).success) {
      if (stop.signal.aborted || running) throw Error('BUSY')
      await accounts.handle(input)
      tools = []
      scanRequested = true
      return view()
    }
    const cmd = command.parse(input)
    if (stop.signal.aborted) throw Error('CLOSED')
    if (cmd.action === 'status') return view()
    if (cmd.action === 'discardHeld') {
      if (
        !store.history().some((row) => row.id === cmd.id && row.receipt === cmd.receipt) ||
        !(await authenticate?.(`discard:${cmd.id}`)) ||
        stop.signal.aborted
      )
        throw Error('DENIED')
      store.discardHeld(cmd.id, cmd.receipt)
    } else if (cmd.action === 'cancel') core.cancel(cmd.id)
    else if (cmd.action === 'deny' || cmd.action === 'revoke') {
      if (!policy.close(cmd.id, cmd.action === 'deny' ? 'denied' : 'revoked')) throw Error('DENIED')
    } else {
      if (!available()) throw Error('DISABLED')
      if (cmd.action === 'refresh' || cmd.action === 'scan') {
        if (cmd.action === 'scan' && polling) await polling
        await poll(cmd.action === 'scan')
      } else if (cmd.action === 'approve' || cmd.action === 'approveBackground' || cmd.action === 'request') {
        const d = [...devices.values()].find((d) => d.targets.some((t) => t.approval === cmd.id))
        const t = d?.targets.find((t) => t.approval === cmd.id)
        if (!d || !t || d.state !== 'online' || !connected(d.connection)) throw Error('STALE')
        await validate(t.tool)
        if (!connected(d.connection) || !d.targets.includes(t) || t.approval !== cmd.id) throw Error('STALE')
        if (cmd.action === 'request') {
          const row = policy.inspect().requests.find((r) => r.id === cmd.id)
          if (!row || ['approved', 'pending'].includes(row.decision.status)) throw Error('DENIED')
          t.approval = policy.submit(t.scope, wanted(t.assignment, d.connection.workspace), randomUUID())
        } else {
          const approved =
            cmd.action === 'approve'
              ? await policy.approve(
                  cmd.id,
                  {
                    permissions: cmd.permissions,
                    expiresAt: Date.now() + cmd.minutes * 60000,
                    runId: null,
                  },
                  cmd.initialLimit,
                  () =>
                    connected(d.connection) &&
                    d.state === 'online' &&
                    d.targets.includes(t) &&
                    t.approval === cmd.id &&
                    (cmd.initialLimit === undefined || !!t.assignment.background),
                )
              : t.assignment.background && (await policy.approveBackground(cmd.id))
          if (!approved) throw Error('DENIED')
          if (!connected(d.connection) || d.state !== 'online' || !d.targets.includes(t)) {
            policy.close(cmd.id, 'revoked')
            throw Error('STALE')
          }
        }
      }
    }
    return view()
  }
  return {
    async personal(input: unknown) {
      const cmd = personalCommand.parse(input)
      const c = store
        .connections()
        .find(
          (row) =>
            row.baseUrl === cmd.baseUrl &&
            row.workspace === cmd.workspace &&
            row.deviceId === cmd.deviceId &&
            row.purpose === 'personal',
        )
      if (!c) throw Error('MISSING')
      const connection = connectionKey(c)
      const current = () => policy.inspect().personal?.find((t) => t.connection === connection)
      // Pairing is setup step 3. Discover locally without starting intake or posting a heartbeat.
      const discoverOptions = async () => {
        const { ready, bindings, defaults } = await registry()
        const inventory = await describeTools(accounts, ready, bindings, defaults)
        if (!paired(c) || editing || !(await isolationAvailable())) return []
        return visible(c, inventory)
          .filter((t) => t.profile.status === 'ready')
          .map((t) => ({
            tool: toolKey(c, t),
            account: t.accountId,
            label: `${t.profile.engine} · ${t.profile.name} · ${t.profile.model ?? 'local'} · ${t.accountId}`,
            limit: policy.backgroundLimit(t.accountId),
          }))
      }
      const change = cmd.change
      if (change?.type === 'revoke') {
        if (current()?.id !== change.id) throw Error('STALE')
        policy.revokePersonal(change.id)
        if (
          running &&
          policy.inspect().requests.some((r) => r.id === running?.approval && r.inheritedFrom === change.id)
        )
          core.cancel(running.id)
      }
      const options = await discoverOptions().catch(() => [])
      if (change?.type === 'enable') {
        const { tool, work, background, limit } = change
        const option = options.find((o) => o.tool === tool)
        if (!option || !paired(c) || !authenticate) throw Error('STALE')
        const ok = await policy.trustPersonal(
          { connection, tool, account: option.account, work, background },
          limit,
          async () =>
            (await authenticate(
              `approve:个人可信设备 / Future owner Agents · ${c.baseUrl} · ${c.workspace} · ${c.ownerId} · ${option.label} · scratch, command, network${work ? ', all authorized projects' : ''}${background ? `, background ${limit}/day` : ''} · until revoked`,
            )) &&
            (await discoverOptions()).some((o) => o.tool === tool) &&
            paired(c),
        )
        if (!ok) throw Error('DENIED')
      }
      return { options, active: current(), ready: paired(c) && options.length > 0 }
    },
    catalog,
    registry,
    handle,
    reconcile() {
      if (!running) return
      const d = running.device
      const target = d.targets.find((t) => t.approval === running?.approval)
      if (
        !connected(d.connection) ||
        !target ||
        (target.share && !repositories?.list(d.connection).some((s) => s.generation === target.share?.generation))
      )
        cancel(d)
    },
    publications() {
      const { epoch } = policy.inspect()
      const result: z.infer<typeof publication>[] = []
      for (const d of devices.values()) {
        const c = d.connection
        const expires = (d.verifiedAt ?? 0) + 15000
        if (expires <= Date.now() || d.state !== 'online' || !connected(c)) continue
        for (const t of d.targets) {
          if (!t.home || !allowed(t, epoch, t.scope.basisId, 'start')) continue
          for (const file of t.home.directives) {
            const parsed = publication.safeParse({
              space: c.workspace,
              bot: t.home.botId,
              agent: t.home.agentId,
              id: identity(c.baseUrl, c.ownerId, c.deviceId, file.path),
              name: file.path,
              version: file.version,
              content: file.content,
              expires,
              allowExport: false,
            })
            if (parsed.success) result.push(parsed.data)
            if (result.length === 32) return result
          }
        }
      }
      return result
    },
    connected(c: DesktopConnection) {
      const device = devices.get(c.secretRef)
      return enabled(c) && device ? device.state !== 'offline' : undefined
    },
    async close() {
      clearInterval(timer)
      stop.abort()
      if (running) core.cancel(running.id)
      await polling?.catch(() => {})
      await running?.done
    },
  }
}
export type RuntimeView = Awaited<ReturnType<ReturnType<typeof createRuntime>['handle']>>
