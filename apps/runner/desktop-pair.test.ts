import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, test, vi } from 'vitest'
import { createPairing } from './desktop-pair.ts'
import { openStore } from './desktop-store.ts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'koi-pair-'))
  const store = openStore(root)
  const vault = new Map<string, unknown>()
  const credentials = new Map<string, string>()
  const used = new Set<string>()
  const ownerId = randomUUID()
  const target = {
    baseUrl: 'https://one.invalid:8443/koi',
    workspace: randomUUID(),
    deviceId: randomUUID(),
    confirmed: true,
  }
  const connect = { ...target, action: 'connect', pairCode: randomUUID(), alias: 'same', purpose: 'personal' }
  const request = vi.fn(async (url: string, options: RequestInit) => {
    const { pairCode, credential, nextCredential, disconnect, purpose } = JSON.parse(String(options.body))
    const workspace = new Headers(options.headers).get('x-workspace-id')
    const key = url.slice(0, url.lastIndexOf('/')) + workspace
    const runnerId = url.split('/').at(-2)
    const validUntil = new Date(Date.now() + 7 * 86400000).toISOString()
    if (url.endsWith('/pair') && !used.has(pairCode)) {
      used.add(pairCode)
      credentials.set(key, randomUUID())
      return Response.json({ runnerId, credential: credentials.get(key), ownerId, purpose, validUntil })
    }
    if (credential && credentials.get(key) === credential) {
      if (disconnect) credentials.delete(key)
      else credentials.set(key, nextCredential)
      return Response.json({ runnerId, validUntil, disconnected: disconnect })
    }
    return new Response(null, { status: 403 })
  })
  vi.stubGlobal('fetch', request)
  onTestFinished(() => {
    vi.unstubAllGlobals()
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  const adapter: NonNullable<Parameters<typeof createPairing>[1]> = async (op, key, value) => {
    if (op === 'get') return vault.get(key) ?? null
    if (op === 'delete') return vault.delete(key)
    return vault.set(key, value)
  }
  return { ...createPairing(store, adapter), adapter, root, request, vault, credentials, store, target, connect }
}
test('isolates identical device and workspace IDs on different services; rotates and disconnects one', async () => {
  const f = fixture()
  const second = { ...f.connect, baseUrl: 'https://two.invalid', pairCode: randomUUID() }
  await Promise.all([f.handle(f.connect), f.handle(second)])
  expect(f.request).toHaveBeenCalledWith(
    `${f.target.baseUrl}/api/v2/devices/${f.target.deviceId}/pair`,
    expect.objectContaining({ redirect: 'error' }),
  )
  const before = f.store.connections()[0]!
  const get = async (value: string) => value
  const previous = await f.withCredential(before, get)
  const result = await f.handle({ ...f.target, action: 'rotate' })
  expect(JSON.stringify(result)).not.toContain('secretRef')
  expect([...f.credentials.values()]).not.toContain(previous)
  await expect(f.withCredential(before, get)).rejects.toThrow('STALE_CONNECTION')
  const current = await f.withCredential(f.store.connections()[0]!, get)
  expect([...f.credentials.values()]).toContain(current)
  expect(JSON.stringify(result)).not.toContain(current)
  expect(readFileSync(join(f.root, 'desktop.sqlite')).includes(current)).toBe(false)
  expect(f.vault.size).toBe(2)
  expect(await f.handle({ ...f.target, action: 'disconnect' })).toMatchObject({ revocationConfirmed: true })
  expect(f.credentials.size).toBe(1)
  expect(f.vault.size).toBe(1)
  expect(f.store.connections().map((c) => c.baseUrl)).toEqual([second.baseUrl])
})
test('rejects insecure, unconfirmed, competing and replayed requests; offline disconnect removes local secret', async () => {
  const f = fixture()
  for (const input of [
    { confirmed: false },
    { baseUrl: 'http://one.invalid' },
    { baseUrl: 'https://name:pass@one.invalid/' },
  ])
    await expect(f.handle({ ...f.connect, ...input })).rejects.toThrow('INVALID_PAIR_COMMAND')
  expect(f.request).not.toHaveBeenCalled()
  const first = f.handle(f.connect)
  await expect(f.handle(f.connect)).rejects.toThrow('CONNECTION_BUSY')
  await first
  await expect(f.handle(f.connect)).rejects.toThrow('PAIRING_FAILED')
  const old = f.store.connections()[0]!
  await f.handle({ ...f.connect, pairCode: randomUUID(), alias: 'changed' })
  expect(f.store.connections()[0]?.alias).toBe('same')
  await expect(f.withCredential(old, async () => true)).rejects.toThrow('STALE_CONNECTION')
  f.request.mockRejectedValueOnce(Error('offline'))
  expect(await f.handle({ ...f.target, action: 'disconnect' })).toEqual({ connections: [], revocationConfirmed: false })
  expect(f.vault.size).toBe(0)
})
test('renews before expiry, refuses expired or missing credentials and rejects a different workspace', async () => {
  const f = fixture()
  await f.handle(f.connect)
  const c = f.store.connections()[0]!
  const use = vi.fn(async () => true)
  await expect(f.withCredential({ ...c, workspace: randomUUID() }, use)).rejects.toThrow()
  const setExpiry = (ms: number) => {
    const entry = [...f.vault.values()][0] as { validUntil: string }
    entry.validUntil = new Date(Date.now() + ms).toISOString()
  }
  setExpiry(-1000)
  await expect(f.withCredential(c, use)).rejects.toThrow('CREDENTIAL_EXPIRED')
  setExpiry(60000)
  await f.withCredential(c, use)
  expect(f.store.connections()[0]?.secretRef).not.toBe(c.secretRef)
  f.vault.clear()
  await expect(f.withCredential(f.store.connections()[0]!, use)).rejects.toThrow()
  expect(use).toHaveBeenCalledTimes(1)
})

test('restoring the pre-disconnect database cannot revive a credential even after offline disconnect', async () => {
  const f = fixture()
  await f.handle(f.connect)
  const file = join(f.root, 'desktop.sqlite')
  const backup = readFileSync(file)
  f.request.mockRejectedValueOnce(Error('offline'))
  await f.handle({ ...f.target, action: 'disconnect' })
  expect(f.credentials.size).toBe(1)
  f.store.close()
  writeFileSync(file, backup)
  const restored = openStore(f.root)
  try {
    const pairing = createPairing(restored, f.adapter)
    expect(await pairing.handle({ action: 'connections' })).toMatchObject({ connections: [{ validUntil: null }] })
    await expect(pairing.withCredential(restored.connections()[0]!, async () => true)).rejects.toThrow()
  } finally {
    restored.close()
  }
})

test('a failed local write revokes the newly issued proof and leaves other spaces connected', async () => {
  const f = fixture()
  await f.handle(f.connect)
  vi.spyOn(f.store, 'saveConnection').mockImplementationOnce(() => {
    throw Error('disk full')
  })
  const next = { ...f.connect, workspace: randomUUID(), deviceId: randomUUID(), pairCode: randomUUID() }
  await expect(f.handle(next)).rejects.toThrow('PAIRING_FAILED')
  expect(f.vault.size).toBe(1)
  expect(f.credentials.size).toBe(1)
  expect(f.store.connections().map((c) => c.workspace)).toEqual([f.target.workspace])
  await f.handle({ ...next, pairCode: randomUUID() })
  expect(f.vault.size).toBe(2)
})

test('browser approval keeps proof local and requires explicit confirmation of a live review', async () => {
  const f = fixture()
  const { baseUrl, workspace, deviceId } = f.target
  const start = () => f.handle({ action: 'browserStart', baseUrl }) as Promise<{ id: string; challenge: string }>
  const review = (id: string) => f.handle({ action: 'browserReview', id, workspace, deviceId })
  const confirm = (id: string) => f.handle({ action: 'browserConfirm', id, confirmed: true })
  const ownerId = randomUUID()
  f.request.mockImplementation(async (_url, options) => {
    const body = JSON.parse(String(options.body))
    const details = { runnerId: deviceId, ownerId, purpose: 'personal', alias: 'Synthetic' }
    if (body.step === 'review')
      return Response.json({
        ...details,
        ownerName: 'Owner',
        workspaceName: 'Space',
        pairUntil: new Date(Date.now() + 30000).toISOString(),
      })
    if (body.step === 'cancel') return Response.json({ runnerId: deviceId, cancelled: true })
    return Response.json({
      ...details,
      credential: randomUUID(),
      validUntil: new Date(Date.now() + 86400000).toISOString(),
    })
  })
  const first = await start()
  await expect(confirm(first.id)).rejects.toThrow()
  expect(f.request).not.toHaveBeenCalled()
  const summary = await review(first.id)
  expect(summary).toMatchObject({ baseUrl, workspace, deviceId, ownerId, alias: 'Synthetic' })
  expect(f.vault.size).toBe(0)
  await f.handle({ action: 'browserCancel', id: first.id })
  await expect(confirm(first.id)).rejects.toThrow()
  const expired = await start()
  await review(expired.id)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31000)
  try {
    await expect(confirm(expired.id)).rejects.toThrow()
  } finally {
    clock.mockRestore()
  }
  expect(f.store.connections()).toHaveLength(0)
  const last = await start()
  const details = await review(last.id)
  await expect(f.handle({ action: 'browserConfirm', id: last.id })).rejects.toThrow()
  const accepted = confirm(last.id)
  await expect(confirm(last.id)).rejects.toThrow()
  const result = await accepted
  expect(f.vault.size).toBe(1)
  const [url, options] = f.request.mock.calls.at(-1)!
  const { verifier } = JSON.parse(String(options.body))
  expect(verifier).toMatch(/^[a-f0-9]{64}$/)
  expect(JSON.stringify([url, last, details, result])).not.toContain(verifier)
  expect(url).not.toContain(last.challenge)
  expect(options.redirect).toBe('error')
  await expect(confirm(last.id)).rejects.toThrow()
})

test('pending delivery keeps its credential for retry without blocking explicit disconnect', async () => {
  const f = fixture()
  await f.handle(f.connect)
  const c = f.store.connections()[0]!
  const run = randomUUID()
  f.store.beginRun(run)
  f.store.finishRun(run, 'completed', { destination: c.secretRef, body: new Uint8Array([1]) })
  const entry = [...f.vault.values()][0] as { validUntil: string; credential: string }
  entry.validUntil = new Date(Date.now() + 60000).toISOString()
  f.request.mockClear()
  await expect(f.handle({ ...f.target, action: 'rotate' })).rejects.toThrow()
  await expect(f.handle({ ...f.connect, pairCode: randomUUID() })).rejects.toThrow()
  expect(await f.withCredential(c, async (proof) => proof === entry.credential)).toBe(true)
  expect(f.request).not.toHaveBeenCalled()
  expect(await f.handle({ ...f.target, action: 'disconnect' })).toMatchObject({
    connections: [],
    revocationConfirmed: true,
  })
})
