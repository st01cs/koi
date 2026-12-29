import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, it } from 'vitest'
import { desktopCore } from './desktop-core.ts'
import { openStore } from './desktop-store.ts'

it('denies before approval, suppresses stale output, interrupts work and never replays after restart', async ({
  onTestFinished,
}) => {
  const root = mkdtempSync('/tmp/koi-core-')
  let store = openStore(root)
  onTestFinished(() => {
    store.close()
    rmSync(root, { recursive: true })
  })
  const core = desktopCore(store, async (_, nonce) => nonce)
  const scope = {
    serviceId: uuid(),
    spaceId: uuid(),
    botId: uuid(),
    agentId: uuid(),
    profileId: uuid(),
    accountId: uuid(),
    projectId: null,
    directoryId: null,
    basisId: uuid(),
  }
  const id = uuid(),
    approval = core.policy.submit(scope, ['read'], id)
  const task = { id, approval, scope, permissions: ['read' as const], deadline: Date.now() + 10000 }
  const run = async () => 'synthetic'
  await expect(core.execute(task, run)).rejects.toThrow('DENIED')
  expect(await core.policy.approve(approval, { permissions: ['read'], expiresAt: null, runId: null })).toBe(true)
  expect(await core.execute(task, run)).toBe('synthetic')
  await expect(core.execute(task, run)).rejects.toThrow('REPLAY')
  const pending = core.execute({ ...task, id: uuid() }, async (signal) => delay(3000, 'late', { signal }))
  await expect(core.execute({ ...task, id: uuid() }, run)).rejects.toThrow('BUSY')
  core.policy.close(approval, 'revoked')
  await expect(pending).rejects.toThrow()
  core.emergencyStop()
  const interrupted = uuid()
  store.beginRun(interrupted)
  store.close()
  store = openStore(root)
  const next = desktopCore(store, async () => null)
  next.policy.resume()
  expect(next.policy.inspect().mode).toBe('stopped')
  expect(
    store
      .history()
      .map((r) => r.state)
      .sort(),
  ).toEqual(['cancelled', 'completed', 'unknown'])
  expect(store.beginRun(interrupted)).toBe(false)
  expect(() => store.beginRun(uuid())).toThrow('BUSY')
})
it('counts background starts across profiles and restarts without consuming interactive allowance', async ({
  onTestFinished,
}) => {
  const root = mkdtempSync('/tmp/koi-limits-')
  let store = openStore(root)
  onTestFinished(() => {
    store.close()
    rmSync(root, { recursive: true })
  })
  const accountId = uuid()
  const task = async (expectedLimit: number, initialLimit?: number) => {
    const core = desktopCore(store, async (_, nonce) => nonce)
    const scope = {
      serviceId: uuid(),
      spaceId: uuid(),
      botId: uuid(),
      agentId: uuid(),
      profileId: uuid(),
      accountId,
      projectId: null,
      directoryId: null,
      basisId: uuid(),
    }
    const id = uuid(),
      approval = core.policy.submit(scope, ['read', 'work', 'background'], id)
    expect(
      await core.policy.approve(
        approval,
        { permissions: ['read', 'work', 'background'], expiresAt: null, runId: null },
        initialLimit,
      ),
    ).toBe(true)
    expect(core.backgroundStatus(scope).limit).toBe(expectedLimit)
    return (background: boolean) =>
      core.execute(
        {
          id: uuid(),
          scope,
          approval,
          permissions: background ? ['read', 'background'] : ['read'],
          deadline: Date.now() + 10000,
        },
        async () => true,
      )
  }
  await expect((await task(0))(true)).rejects.toThrow('DAILY_LIMIT')
  const run = await task(20, 20)
  for (let i = 0; i < 20; i++) expect(await run(true)).toBe(true)
  store.close()
  store = openStore(root)
  const next = await task(20)
  await expect(next(true)).rejects.toThrow('DAILY_LIMIT')
  expect(await next(false)).toBe(true)
})
