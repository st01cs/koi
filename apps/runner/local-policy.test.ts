import { randomUUID as uuid } from 'node:crypto'
import { expect, it } from 'vitest'
import { createLocalPolicy, type LocalPolicyState } from './local-policy.ts'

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
const run = uuid()
const grant = { permissions: ['read' as const], expiresAt: null, runId: run }
function fixture() {
  let saved: LocalPolicyState | null = null
  const env = { at: 1, fail: false, confirm: async (nonce: string): Promise<string | null> => nonce }
  function open() {
    return createLocalPolicy(
      {
        load: () => saved,
        save(next) {
          if (env.fail) throw Error('offline')
          saved = JSON.parse(JSON.stringify(next))
        },
      },
      (_, nonce) => env.confirm(nonce),
      () => env.at,
    )
  }
  const policy = open()
  const task = uuid(),
    id = policy.submit(scope, ['read', 'originalWrite'], task)
  const epoch = policy.inspect().epoch
  return { env, policy, open, id, task, epoch }
}
it('merges pending requests and enforces the approved subset, basis and run', async () => {
  const { policy: p, id, task, epoch, open } = fixture()
  expect(p.submit(scope, ['originalWrite', 'read'], uuid())).toBe(id)
  expect(p.inspect().requests[0]?.tasks).toHaveLength(2)
  expect(await p.approve(id, { ...grant, permissions: ['network'] })).toBe(false)
  expect(await p.approve(id, grant)).toBe(true)
  const q = open()
  expect(q.submit(scope, ['read', 'originalWrite'], task)).toBe(id)
  expect(q.allows(id, scope, ['read'], run, epoch, 'start')).toBe(true)
  expect(q.allows(id, scope, ['read', 'originalWrite'], run, epoch, 'start')).toBe(false)
  expect(q.allows(id, scope, ['read'], uuid(), epoch, 'start')).toBe(false)
  expect(q.allows(id, { ...scope, basisId: uuid() }, ['read'], run, epoch, 'start')).toBe(false)
})
it.each(['denied', 'withdrawn', 'revoked'] as const)('keeps %s requests closed across retries', async (status) => {
  const { policy, id, task, open } = fixture()
  expect(policy.close(id, status)).toBe(true)
  const p = open()
  expect(p.submit(scope, ['read', 'originalWrite'], task)).toBe(id)
  expect(await p.approve(id, grant)).toBe(false)
})
it('expires pending at seven days even during confirmation', async () => {
  const { env, policy, id, open } = fixture()
  env.confirm = async (nonce) => {
    env.at += 604800000
    return nonce
  }
  expect(await policy.approve(id, grant)).toBe(false)
  expect(open().inspect().requests[0]?.decision.status).toBe('expired')
})
it.each(['expiry', 'revocation'])('blocks active use on %s without affecting another agent', async (reason) => {
  const { env, policy: p, id, epoch, open } = fixture()
  const other = { ...scope, agentId: uuid() },
    second = p.submit(other, ['read'], uuid())
  await p.approve(id, { ...grant, expiresAt: 10 })
  await p.approve(second, grant)
  expect(p.allows(id, scope, ['read'], run, epoch, 'start')).toBe(true)
  p.pause()
  expect(p.allows(id, scope, ['read'], run, epoch, 'start')).toBe(false)
  expect(p.allows(id, scope, ['read'], run, epoch, 'continue')).toBe(true)
  if (reason === 'expiry') env.at = 10
  else p.close(id, 'revoked')
  const q = open()
  expect(q.allows(id, scope, ['read'], run, epoch, 'continue')).toBe(false)
  expect(q.allows(second, other, ['read'], run, epoch, 'continue')).toBe(true)
})
it('rejects cancelled and replayed identity checks and fences pre-stop runs after offline restart', async () => {
  const { env, policy: p, id, epoch, open } = fixture()
  let stale = ''
  env.confirm = async (nonce) => {
    stale = nonce
    return null
  }
  const sensitive = { ...grant, permissions: ['originalWrite' as const] }
  expect(await p.approve(id, sensitive)).toBe(false)
  env.confirm = async () => stale
  expect(await p.approve(id, sensitive)).toBe(false)
  env.confirm = async (nonce) => nonce
  expect(await p.approve(id, sensitive)).toBe(true)
  p.emergencyStop()
  const q = open()
  q.resume()
  expect(q.inspect().mode).toBe('stopped')
  env.confirm = async () => stale
  expect(await q.recover()).toBe(false)
  env.confirm = async (nonce) => {
    q.emergencyStop()
    return nonce
  }
  expect(await q.recover()).toBe(false)
  env.confirm = async (nonce) => nonce
  expect(await q.recover()).toBe(true)
  expect(q.allows(id, scope, ['originalWrite'], run, epoch, 'continue')).toBe(false)
  expect(q.allows(id, scope, ['originalWrite'], run, q.inspect().epoch, 'start')).toBe(true)
})
it('rejects unexpected persisted data and never enables access on failed writes', async () => {
  const { policy: p, id, epoch, env, open } = fixture()
  expect(() =>
    createLocalPolicy(
      { load: () => ({ ...p.inspect(), secret: 'synthetic' }), save: () => undefined },
      async () => null,
    ),
  ).toThrow()
  env.fail = true
  await expect(p.approve(id, grant)).rejects.toThrow()
  expect(p.allows(id, scope, ['read'], run, epoch, 'start')).toBe(false)
  env.fail = false
  await p.approve(id, grant)
  env.fail = true
  expect(() => p.emergencyStop()).toThrow()
  expect(p.allows(id, scope, ['read'], run, epoch, 'continue')).toBe(false)
  env.fail = false
  p.emergencyStop()
  expect(open().inspect().mode).toBe('stopped')
})

it('supplements only requested background permission and preserves expiry, scope and failed confirmation', async () => {
  const { policy, env, open, epoch } = fixture()
  const id = policy.submit(scope, ['work', 'background'], uuid())
  const grant = { permissions: ['work' as const], expiresAt: 10, runId: run }
  expect(await policy.approve(id, grant)).toBe(true)
  env.confirm = async () => null
  expect(await policy.approveBackground(id)).toBe(false)
  const allowed = (idRun = run) => open().allows(id, scope, ['work', 'background'], idRun, epoch, 'start')
  expect(allowed()).toBe(false)
  env.confirm = async (nonce) => nonce
  expect(await policy.approveBackground(id)).toBe(true)
  expect(allowed()).toBe(true)
  expect(allowed(uuid())).toBe(false)
  env.at = 10
  expect(allowed()).toBe(false)
})
it('revocation wins during background confirmation', async () => {
  const { policy, env } = fixture()
  const id = policy.submit(scope, ['work', 'background'], uuid())
  await policy.approve(id, { permissions: ['work'], expiresAt: 10, runId: null })
  env.confirm = async (nonce) => {
    policy.close(id, 'revoked')
    return nonce
  }
  expect(await policy.approveBackground(id)).toBe(false)
  expect(policy.inspect().requests.at(-1)?.decision.status).toBe('revoked')
})

it('AC-DESK-17/19/33 commits a pending grant and initial account cap together or neither', async () => {
  const { policy, open, env } = fixture()
  const id = policy.submit(scope, ['work', 'background'], uuid())
  const approve = (current = () => true) =>
    policy.approve(id, { ...grant, permissions: ['work', 'background'] }, 4, current)
  const checkPending = () => {
    for (const p of [policy, open()]) {
      expect(p.backgroundLimit(scope.accountId)).toBe(0)
      expect(p.inspect().requests.find((r) => r.id === id)?.decision.status).toBe('pending')
    }
  }
  env.confirm = async () => null
  expect(await approve()).toBe(false)
  checkPending()
  let connected = true
  env.confirm = async (nonce) => {
    connected = false
    return nonce
  }
  expect(await approve(() => connected)).toBe(false)
  checkPending()
  env.confirm = async (nonce) => nonce
  env.fail = true
  await expect(approve()).rejects.toThrow('offline')
  checkPending()
  env.fail = false
  expect(await approve()).toBe(true)
  const restarted = open()
  expect(restarted.backgroundLimit(scope.accountId)).toBe(4)
  expect(restarted.backgroundLimit(uuid())).toBe(0)
  expect(restarted.inspect().requests.find((r) => r.id === id)?.decision.status).toBe('approved')
})

it('keeps a concurrent account limit edit instead of overwriting it after authentication', async () => {
  const { policy, open, env } = fixture()
  const id = policy.submit(scope, ['work', 'background'], uuid())
  env.confirm = async (nonce) => {
    policy.setLimit(scope.accountId, 2)
    return nonce
  }
  expect(await policy.approve(id, { ...grant, permissions: ['work', 'background'] }, 9)).toBe(false)
  expect(open().backgroundLimit(scope.accountId)).toBe(2)
  expect(
    open()
      .inspect()
      .requests.find((r) => r.id === id)?.decision.status,
  ).toBe('pending')
})

it('AC-RUN-02 trust is prospective, exact, atomic and cannot revive prior decisions', async () => {
  const { policy: p, open, env, id, epoch } = fixture()
  const input = { connection: uuid(), tool: uuid(), account: scope.accountId, work: true, background: true }
  expect(await p.trustPersonal(input, 3, async () => false)).toBe(false)
  expect(p.backgroundLimit(input.account)).toBe(0)
  expect(p.close(id, 'denied')).toBe(true)
  expect(await p.trustPersonal(input, 3, async () => true)).toBe(true)
  env.at = 4
  const q = open()
  const origin = { connection: input.connection, tool: input.tool, created: 3 }
  const fresh = () => ({ ...scope, agentId: uuid(), basisId: uuid() })
  for (const source of [
    undefined,
    { ...origin, created: 1 },
    { ...origin, tool: uuid() },
    { ...origin, connection: uuid() },
  ])
    q.submit(fresh(), ['read'], uuid(), source)
  q.submit({ ...scope, basisId: uuid() }, ['read'], uuid(), origin)
  q.submit(fresh(), ['originalWrite'], uuid(), origin)
  expect(q.inspect().requests.some((r) => r.decision.status === 'approved')).toBe(false)
  const target = fresh()
  const inherited = q.submit(target, ['work', 'background'], uuid(), origin)
  expect(q.allows(inherited, target, ['background'], run, epoch, 'start')).toBe(true)
  const second = fresh()
  const another = q.submit(second, ['read'], uuid(), origin)
  expect(q.allows(another, second, ['read'], run, epoch, 'start')).toBe(true)
  expect(q.close(inherited, 'revoked')).toBe(true)
  expect(q.allows(another, second, ['read'], run, epoch, 'start')).toBe(true)
  q.emergencyStop()
  expect(await q.recover()).toBe(true)
  expect(open().inspect().personal).toEqual([])
  expect(open().inspect().requests.at(-1)?.decision.status).toBe('revoked')
})
