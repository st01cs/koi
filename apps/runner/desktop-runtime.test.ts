import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { report } from '../../packages/operations/routing.ts'
import { runProcess } from './adapters.ts'
import { desktopCore } from './desktop-core.ts'
import { createRuntime } from './desktop-runtime.ts'
import { newSecretRef, openStore } from './desktop-store.ts'
import { scanTools } from './tool-catalog.ts'

vi.mock('./engine-sandbox.ts', () => ({
  isolationAvailable: async () => true,
  sandbox: () => ({ binary: 'synthetic', args: [] }),
}))
vi.mock('./adapters.ts', () => ({ runProcess: vi.fn(async () => 'synthetic reply') }))
vi.mock('./tool-catalog.ts', async (load) => ({
  ...(await load<typeof import('./tool-catalog.ts')>()),
  scanTools: vi.fn(),
}))

it.for(['codex', 'claude', 'gemini', 'opencode'])(
  '%s requires onboarding, an enabled connection, full approval and a pinned tool before answering once',
  async (engine, { onTestFinished }) => {
    vi.clearAllMocks()
    const root = mkdtempSync('/tmp/koi-runtime-')
    const store = openStore(root)
    const c = {
      deviceId: uuid(),
      ownerId: uuid(),
      workspace: uuid(),
      baseUrl: 'https://synthetic.invalid',
      purpose: 'personal' as const,
      alias: 'Synthetic',
      secretRef: newSecretRef(),
    }
    store.saveConnection(c)
    const key = uuid(),
      credential = uuid()
    const pins = ['codex', 'claude', 'gemini', 'opencode'].map((name) => ({ name, path: join(root, name) }))
    for (const pin of pins) writeFileSync(pin.path, 'never invoke', { mode: 0o700 })
    const catalog = await vi.importActual<typeof import('./tool-catalog.ts')>('./tool-catalog.ts')
    vi.stubEnv('HOME', root)
    vi.stubEnv('CODEX_HOME', undefined)
    vi.stubEnv('CLAUDE_CONFIG_DIR', undefined)
    vi.stubEnv('XDG_CONFIG_HOME', undefined)
    vi.mocked(scanTools).mockImplementation(() => catalog.scanTools([root]))
    for (const name of ['CODEX_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'OPENAI_API_KEY']) vi.stubEnv(name, key)
    for (const name of ['OPENAI_BASE_URL', 'ANTHROPIC_BASE_URL', 'GOOGLE_GEMINI_BASE_URL']) vi.stubEnv(name, undefined)
    let draining = false,
      hasJob = true
    let enabled = false,
      confirmed = false
    const core = desktopCore(store, async (_, nonce) => (confirmed ? nonce : null))
    const start = () =>
      createRuntime({
        root,
        store,
        core,
        pairing: { withCredential: async (_, use) => use(credential) },
        authenticate: async () => confirmed,
        canStart: () => !draining,
        enabled: (conn) => enabled && (!conn || !store.connectionPaused(conn)),
      })
    let runtime = start()
    onTestFinished(async () => {
      await runtime.close()
      store.close()
      vi.unstubAllEnvs()
      vi.unstubAllGlobals()
      rmSync(root, { recursive: true })
    })
    const botId = uuid(),
      agentId = uuid()
    let id = uuid()
    let receipt = false
    const reports = [] as ReturnType<typeof report.parse>[]
    const post = vi.fn(async (_url: string, init: RequestInit) => {
      const body = report.parse(JSON.parse(String(init.body)))
      reports.push(body)
      const profile = body.profiles!.find((p) => p.engine === engine)!
      const a = {
        agentId,
        botId,
        model: 'synthetic',
        engine: profile.engine,
        profile: profile.key,
        fingerprint: profile.fingerprint,
        mode: 'scratch',
        bindingId: null,
      }
      return Response.json({
        runnerId: new URL(_url).pathname.split('/').at(-2),
        chatReceipt: receipt ? { id, status: 'passed' } : undefined,
        paused: false,
        scanRequested: false,
        lastSeen: new Date().toISOString(),
        assignments: [a],
        homes: body.accepting
          ? [
              {
                agentId,
                botId,
                revision: 1,
                directives: [{ path: 'INSTRUCTIONS.md', version: 1, content: 'Synthetic only' }],
              },
            ]
          : [],
        chat:
          hasJob && body.accepting
            ? {
                ...a,
                id,
                prompt: 'synthetic prompt',
                test: false,
                expiresAt: new Date(Date.now() + 120000).toISOString(),
              }
            : null,
      })
    })
    vi.stubGlobal('fetch', post)
    const refresh = () => runtime.handle({ action: 'refresh' })
    await expect(refresh()).rejects.toThrow('DISABLED')
    enabled = true
    store.pauseConnection(c, true)
    await refresh()
    expect(scanTools).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
    store.pauseConnection(c, false)
    const view = await refresh()
    expect(view.profiles).toHaveLength(4)
    expect(view.devices[0]?.state).toBe('online')
    expect(JSON.stringify(view)).not.toContain(key)
    expect(JSON.stringify(view)).not.toContain(credential)
    const request = view.requests[0]!
    expect(core.policy.inspect().requests[0]?.scope.serviceId).toBe(c.deviceId)
    const approve = { action: 'approve', id: request.id, minutes: 5, permissions: request.permissions }
    await expect(runtime.handle(approve)).rejects.toThrow('DENIED')
    confirmed = true
    await runtime.handle({ ...approve, permissions: ['read'] })
    await refresh()
    expect(reports.at(-1)?.accepting).toBe(false)
    await runtime.handle({ action: 'revoke', id: request.id })
    const next = await runtime.handle({ action: 'request', id: request.id })
    await runtime.handle({ ...approve, id: next.requests[0]!.id })
    draining = true
    await refresh()
    expect(reports.at(-1)?.accepting).toBe(false)
    expect(runProcess).not.toHaveBeenCalled()
    draining = false
    await refresh()
    await vi.waitFor(() => expect(store.history()[0]?.state).toBe('completed'))
    draining = true
    expect(runtime.publications()).toMatchObject([{ content: 'Synthetic only', allowExport: false }])
    expect(store.pendingResults()).toBe(1)
    expect(Buffer.from(store.waiting(c.secretRef)!.body).includes('synthetic reply')).toBe(false)
    await runtime.close()
    expect(runtime.publications()).toEqual([])
    runtime = start()
    await refresh()
    expect(reports.at(-1)?.chatResult).toBeUndefined()
    post.mockRejectedValueOnce(Error('offline'))
    expect((await refresh()).devices[0]?.state).toBe('offline')
    await refresh()
    expect(reports.at(-1)?.chatResult).toEqual({ id, text: 'synthetic reply' })
    expect(store.pendingResults()).toBe(1)
    receipt = true
    await refresh()
    expect(store.pendingResults()).toBe(0)
    draining = false
    await refresh()
    expect(runProcess).toHaveBeenCalledTimes(1)
    await refresh()
    expect(reports.at(-1)?.chatResult).toEqual({ id, error: 'failed' })
    id = uuid()
    vi.mocked(runProcess).mockImplementationOnce(
      async (_cmd, _cwd, _prompt, signal) =>
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('aborted')), { once: true })),
    )
    await refresh()
    await vi.waitFor(() => expect(runProcess).toHaveBeenCalledTimes(2))
    expect((await runtime.handle({ action: 'status' })).running?.id).toBe(id)
    await runtime.handle({ action: 'cancel', id })
    await vi.waitFor(() => expect(store.history()[0]?.state).toBe('cancelled'))
    await refresh()
    expect(reports.at(-1)?.chatResult).toEqual({ id, error: 'failed' })
    hasJob = false
    const other = { ...c, alias: 'Second', workspace: uuid(), deviceId: uuid(), secretRef: newSecretRef() }
    store.saveConnection(other)
    const second = (await refresh()).agents.find((a) => a.alias === other.alias)!
    await runtime.handle({ ...approve, id: second.id })
    const turns: string[] = []
    for (let i = 0; i < 4; i++) {
      await refresh()
      const intake = post.mock.calls
        .slice(-2)
        .filter(([, init]) => report.parse(JSON.parse(String(init.body))).accepting)
      expect(intake).toHaveLength(1)
      turns.push(intake[0]![0])
    }
    expect(turns[0]).not.toBe(turns[1])
    expect(turns.slice(2)).toEqual(turns.slice(0, 2))
    store.rotateSecret(other.secretRef, newSecretRef())
    const reconnect = await refresh()
    expect(reconnect.requests.find((r) => r.id === second.id)?.status).toBe('revoked')
    const after = reconnect.agents.find((a) => a.alias === other.alias)!
    expect(after.id).not.toBe(second.id)
    expect(reconnect.requests.find((r) => r.id === after.id)?.status).toBe('pending')
    store.pauseConnection(other, true)
    hasJob = true
    id = uuid()
    const env = view.profiles.find((p) => p.key.startsWith(engine + '-'))!.keyEnv
    vi.stubEnv(env, uuid())
    await refresh()
    expect(runProcess).toHaveBeenCalledTimes(2)
    await refresh()
    expect(reports.at(-1)?.chatResult).toEqual({ id, error: 'denied' })
    expect(reports.at(-1)?.approvedAgents).toEqual([])
    const held = uuid()
    store.beginRun(held)
    store.finishRun(held, 'completed', { destination: c.secretRef, body: Buffer.from('not-decryptable') })
    store.settle(c.secretRef, held, 'failed')
    await refresh()
    expect(reports.at(-1)?.chatResult).toBeUndefined()
    const discard = { action: 'discardHeld', id: held, receipt: 'failed' }
    confirmed = false
    await expect(runtime.handle(discard)).rejects.toThrow('DENIED')
    expect(store.pendingResults()).toBe(1)
    confirmed = true
    await runtime.handle(discard)
    expect(store.pendingResults()).toBe(0)
  },
)

it.for(['policy', 'visual', 'combined', 'personal'])('AC-RUN-02 AC-VIS-14 %s', async (scenario, { onTestFinished }) => {
  const root = mkdtempSync('/tmp/koi-work-scope-')
  const store = openStore(root)
  const c = {
    deviceId: uuid(),
    ownerId: uuid(),
    workspace: uuid(),
    baseUrl: 'https://synthetic.invalid',
    purpose: 'personal' as const,
    alias: 'Synthetic',
    secretRef: newSecretRef(),
  }
  store.saveConnection(c)
  const reviews: unknown[] = []
  let quota = 0,
    resources = true
  const core = desktopCore(
    store,
    async (review, nonce) => {
      reviews.push(review)
      return nonce
    },
    () => quota,
    (background) => !background || resources,
  )
  let enabled = scenario !== 'personal'
  const credential = uuid()
  const runtime = createRuntime({
    root,
    store,
    core,
    pairing: { withCredential: async (_, use) => use(credential) },
    enabled: () => enabled,
    authenticate: async (prompt) => {
      reviews.push(prompt)
      return true
    },
  })
  onTestFinished(async () => {
    await runtime.close()
    store.close()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    rmSync(root, { recursive: true })
  })
  vi.stubEnv('HOME', root)
  vi.stubEnv('CODEX_HOME', undefined)
  vi.stubEnv('OPENAI_BASE_URL', undefined)
  vi.stubEnv('CODEX_API_KEY', uuid())
  writeFileSync(join(root, 'codex'), 'never invoke', { mode: 0o700 })
  const catalog = await vi.importActual<typeof import('./tool-catalog.ts')>('./tool-catalog.ts')
  vi.mocked(scanTools).mockImplementation(() => catalog.scanTools([root]))
  const agentId = uuid(),
    botId = uuid(),
    scopeId = uuid(),
    bindingId = uuid(),
    projectId = uuid()
  let created: string | undefined
  let workspaceId = uuid()
  let supportsBackgroundBlocks = false
  const issueId = uuid()
  const now = new Date().toISOString()
  const workRun = {
    id: uuid(),
    issueId,
    actorId: botId,
    status: 'running',
    revision: 1,
    leaseUntil: new Date(Date.now() + 60000).toISOString(),
  }
  const content = { blocks: [{ type: 'visual', summary: '18 done', source: 'root = Metric("Done", 18)' }] }
  const submissions: unknown[] = []
  const leases: string[] = []
  const reports: ReturnType<typeof report.parse>[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    if (url.endsWith('/lease')) {
      leases.push(body.bindingId)
      if (scenario === 'visual')
        return Response.json({
          job: {
            token: uuid(),
            visual: true,
            visualDisabled: ['FollowUp'],
            directives: [],
            memories: [],
            issue: {
              id: issueId,
              key: 'TEST-2',
              title: 'OpenUI',
              description: '迭代报告',
              projectId,
              type: 'Task',
              status: 'Doing',
              priority: 'medium',
              assigneeId: botId,
              assignment: 'accepted',
              revision: 1,
              version: 1,
              parentId: null,
              labels: [],
              blockedBy: [],
              sprintId: null,
              rank: 1,
              createdAt: now,
              updatedAt: now,
              criteria: [],
              fields: {},
              ready: true,
            },
            run: {
              ...workRun,
              data: {
                background: true,
                agentId,
                runnerId: c.deviceId,
                bindingId,
                engine: 'codex',
                mode: 'scratch',
                connectionAuth: 'apiKey',
                customEndpoint: false,
                model: 'synthetic',
                scope: 'write',
                tools: [],
                timeoutMinutes: 5,
              },
            },
          },
        })
      return Response.json({ job: null })
    }
    if (url.includes(`/runs/${workRun.id}/`)) {
      if (url.endsWith('/submit')) submissions.push(body.content)
      return Response.json({ ...workRun, currentRevision: 1 })
    }
    const input = report.parse(body)
    reports.push(input)
    const p = input.profiles![0]!
    return Response.json({
      runnerId: c.deviceId,
      supportsBackgroundBlocks,
      paused: false,
      scanRequested: false,
      lastSeen: new Date().toISOString(),
      personalAgents: created ? { [agentId]: created } : {},
      assignments:
        scenario === 'personal' && !created
          ? []
          : [
              {
                agentId,
                botId,
                model: scenario === 'personal' ? 'local' : 'synthetic',
                engine: p.engine,
                profile: p.key,
                fingerprint: p.fingerprint,
                mode: 'scratch',
                bindingId,
                projectId,
                scopeId,
                projectScope: { type: 'workspace', workspaceId },
                bindings: [{ bindingId, projectId, projectKey: 'TEST' }],
                background: true,
              },
            ],
      homes: input.accepting
        ? [
            {
              agentId,
              botId,
              revision: 1,
              directives: [{ path: 'INSTRUCTIONS.md', version: 1, content: 'Synthetic only' }],
            },
          ]
        : [],
      pendingBindings:
        input.backgroundAgents?.includes(agentId) && input.approved.includes(bindingId) ? [bindingId] : [],
      chat: null,
    })
  })
  const refresh = () => runtime.handle({ action: 'refresh' })
  if (scenario === 'personal') {
    await expect(refresh()).rejects.toThrow('DISABLED')
    const cmd = { action: 'personal', baseUrl: c.baseUrl, workspace: c.workspace, deviceId: c.deviceId }
    const { options, active } = await runtime.personal(cmd)
    expect(active).toBeUndefined()
    const trusted = await runtime.personal({
      ...cmd,
      change: { type: 'enable', tool: options[0]!.tool, work: true, background: true, limit: 3 },
    })
    expect(reports).toEqual([])
    enabled = true
    workspaceId = c.workspace
    await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(trusted.active!.since))
    created = new Date().toISOString()
    await refresh()
    await refresh()
    expect(reports.at(-1)).toMatchObject({
      approvedAgents: [agentId],
      approved: [bindingId],
      backgroundAgents: [agentId],
    })
    expect(reviews).toHaveLength(1)
    await runtime.personal({ ...cmd, change: { type: 'revoke', id: trusted.active!.id } })
    await refresh()
    expect(reports.at(-1)).toMatchObject({ approvedAgents: [], approved: [], backgroundAgents: [] })
    return
  }
  expect((await refresh()).agents[0]?.projects).toEqual([])
  workspaceId = c.workspace
  const view = await refresh()
  expect(view.agents[0]?.projects).toEqual(['TEST'])
  const request = view.requests.find((r) => r.id === view.agents[0]?.id)!
  expect(request.status).toBe('pending')
  expect(request.permissions).toEqual(expect.arrayContaining(['work', 'background']))
  if (scenario === 'combined') {
    const cmd = { action: 'approve', id: request.id, permissions: request.permissions, minutes: 5, initialLimit: 3 }
    quota = 1
    await expect(runtime.handle(cmd)).rejects.toThrow('DENIED')
    quota = 0
    await expect(runtime.handle({ ...cmd, permissions: ['work'] })).rejects.toThrow('DENIED')
    expect(reviews).toHaveLength(0)
    const approved = await runtime.handle(cmd)
    const account = view.agents[0]!.account
    expect(reviews).toEqual([
      expect.objectContaining({
        initialLimit: 3,
        request: expect.objectContaining({ id: request.id, scope: expect.objectContaining({ accountId: account }) }),
        grant: expect.objectContaining({ permissions: request.permissions }),
      }),
    ])
    expect(approved.agents[0]?.background?.limit).toBe(3)
    expect(approved.requests.find((r) => r.id === request.id)?.status).toBe('approved')
    await expect(runtime.handle(cmd)).rejects.toThrow('DENIED')
    expect(reviews).toHaveLength(1)
    core.policy.setLimit(account, 0)
    expect((await runtime.handle({ action: 'status' })).agents[0]?.background?.limit).toBe(0)
    return
  }
  quota = 1
  expect((await refresh()).agents[0]?.background?.limit).toBe(1)
  expect(reports.at(-1)?.approvedAgents).toEqual([])
  expect(reports.at(-1)?.backgroundAgents).toEqual([])
  await runtime.handle({
    action: 'approve',
    id: request.id,
    permissions: request.permissions.filter((p) => p !== 'background'),
    minutes: 5,
  })
  await refresh()
  expect(reports.at(-1)).toMatchObject({
    approvedAgents: [agentId],
    approved: [bindingId],
    backgroundAgents: [],
    accepting: true,
  })
  expect(reports.at(-1)?.backgroundBlocks).toBeUndefined()
  supportsBackgroundBlocks = true
  await refresh()
  const denied = await refresh()
  expect(denied.agents[0]?.background?.reported).toBe('BACKGROUND_PERMISSION_REQUIRED')
  expect(reports.at(-1)?.backgroundBlocks).toEqual([{ agentId, reason: 'BACKGROUND_PERMISSION_REQUIRED' }])
  quota = 0
  expect(leases).toEqual([])
  await runtime.handle({ action: 'approveBackground', id: request.id })
  const blocked = await refresh()
  expect(reports.at(-1)?.approved).toEqual([bindingId])
  expect(reports.at(-1)?.backgroundAgents).toEqual([])
  expect(reports.at(-1)?.backgroundBlocks).toEqual([{ agentId, reason: 'BACKGROUND_QUOTA_ZERO' }])
  expect(blocked.agents[0]?.background).toMatchObject({ limit: 0, used: 0, resources: true })
  expect(leases).toEqual([])
  quota = 1
  resources = false
  expect((await refresh()).agents[0]?.background).toMatchObject({ limit: 1, resources: false })
  expect(reports.at(-1)?.backgroundAgents).toEqual([])
  expect(reports.at(-1)?.backgroundBlocks).toEqual([{ agentId, reason: 'BACKGROUND_RESOURCE_BLOCKED' }])
  if (scenario === 'visual')
    vi.mocked(runProcess).mockImplementationOnce(
      async (_command, _cwd, prompt, _signal, _secrets, _expected, onContent) => {
        if (prompt.includes('koi-visualize') && !prompt.includes('FollowUp')) onContent?.(content)
        return '18 done'
      },
    )
  resources = true
  expect((await refresh()).agents[0]?.background?.reported).toBe('eligible')
  expect(reports.at(-1)?.backgroundBlocks).toBeUndefined()
  expect(reports.at(-1)?.backgroundAgents).toEqual([agentId])
  expect(leases).toEqual([bindingId])
  if (scenario === 'visual') {
    await vi.waitFor(() => expect(submissions).toEqual([content]))
    return
  }
  const run = uuid()
  const scope = core.policy.inspect().requests.find((r) => r.id === request.id)!.scope
  await core.execute(
    { id: run, approval: request.id, scope, permissions: request.permissions, deadline: Date.now() + 60000 },
    async () => {
      await refresh()
      expect(reports.at(-1)).toMatchObject({ accepting: false, backgroundAgents: [agentId] })
      expect(leases).toEqual([bindingId])
    },
  )
  expect((await refresh()).agents[0]?.background).toMatchObject({ limit: 1, used: 1 })
  expect(reports.at(-1)?.backgroundAgents).toEqual([])
  expect(reports.at(-1)?.backgroundBlocks).toEqual([{ agentId, reason: 'BACKGROUND_QUOTA_EXHAUSTED' }])
  quota = 2
  await runtime.handle({ action: 'revoke', id: request.id })
  await refresh()
  expect(reports.at(-1)?.approved).toEqual([])
  expect(leases).toEqual([bindingId])
})
