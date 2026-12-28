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
