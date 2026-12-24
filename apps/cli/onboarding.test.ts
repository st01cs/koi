import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Fastify from 'fastify'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'

const api = Fastify()
const home = mkdtempSync(join(tmpdir(), 'koi-onboarding-'))
const entry = fileURLToPath(new URL('./index.ts', import.meta.url))
const botId = '95d68798-7b6e-4769-ac53-0ffc05e04771'
const runnerId = '08b246e3-7d20-4171-92ae-a873954182bb'
const requestId = '74d36c3b-18c9-4040-9c43-fcaa85a1a195'
const profile = {
  key: 'codex-default',
  fingerprint: 'fp1',
  engine: 'codex',
  auth: 'local',
  name: 'Local',
  status: 'ready',
}
const writes: unknown[] = []
let url: string
api.get('/api/v2/capabilities', async () => ({
  apiVersion: 'v2',
  identityModel: 'bot',
  stage: 'live',
  capabilities: ['bots'],
  legacyWrites: true,
}))
api.get('/api/v2/bots', async () => ({ items: [{ id: botId, username: 'atlas' }] }))
api.get('/api/v2/devices', async () => ({
  items: [
    { id: runnerId, name: 'macbook-pro', report: { profiles: [profile] } },
    { id: requestId, name: 'shared', report: null },
    { id: botId, name: 'shared', report: null },
  ],
}))
api.all('/api/v2/*', async (req, reply) => {
  const write = { path: req.url, method: req.method, input: req.body, key: req.headers['idempotency-key'] }
  writes.push(write)
  if (req.method === 'POST' && req.url.endsWith('/onboarding')) {
    if ((req.body as { fingerprint: string }).fingerprint !== 'fp1')
      return reply.code(409).send({ error: { code: 'PROFILE_CHANGED', message: 'Check the current profile' } })
    return { pending: true, request: { id: requestId, required: ['device', 'account'] } }
  }
  return write
})
beforeAll(async () => {
  url = await api.listen({ host: '127.0.0.1', port: 0 })
})
beforeEach(() => {
  writes.length = 0
})
afterAll(async () => {
  await api.close()
})

async function run(...args: string[]) {
  const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), entry, ...args, '--json'], {
    cwd: home,
    env: { CLI_HOME: home, API_URL: url, API_TOKEN: 'synthetic', WORKSPACE_ID: 'ws', PROJECT_ID: requestId },
  })
  let out = '',
    err = ''
  child.stdout.on('data', (chunk) => {
    out += chunk
  })
  child.stderr.on('data', (chunk) => {
    err += chunk
  })
  child.stdin.end()
  const code = await new Promise((resolve) => child.on('close', resolve))
  return { code, value: JSON.parse(code ? err : out) }
}
const add = ['bot', 'agent', 'add', 'atlas']
const target = ['--runner', 'macbook-pro', '--profile', 'codex-default']
test('CLI resolves names, pins fingerprints, and submits only the requested scope', async () => {
  expect(await run('runner', 'agents', '--runner', 'macbook-pro')).toEqual({
    code: 0,
    value: { runnerId, items: [profile], total: 1 },
  })
  expect(await run('bot', 'runner', 'link', 'atlas', '--runner', 'macbook-pro')).toMatchObject({
    code: 0,
    value: { path: `/api/v2/bots/${botId}/runners`, input: { runnerId } },
  })
  const result = await run(
    '--profile',
    'human',
    ...add,
    ...target,
    '--default',
    '--non-interactive',
    '--idempotency-key',
    'attempt',
  )
  expect(result).toMatchObject({
    code: 0,
    value: { pending: true, request: { id: requestId }, next: { action: 'await_grants' } },
  })
  expect(writes).toEqual([
    { path: `/api/v2/bots/${botId}/runners`, method: 'POST', input: { runnerId } },
    {
      path: `/api/v2/bots/${botId}/onboarding`,
      method: 'POST',
      input: { runnerId, profile: 'codex-default', fingerprint: 'fp1', makeDefault: true },
      key: 'attempt',
    },
  ])
})
test('CLI does not select a target, change a pinned profile or approve grants by default', async () => {
  expect(await run(...add, '--non-interactive')).toMatchObject({
    code: 2,
    value: { error: { code: 'INVALID_INPUT', recovery: 'correct_input' } },
  })
  expect(await run(...add, '--runner', 'shared', '--profile', 'codex-default')).toMatchObject({
    code: 4,
    value: { error: { code: 'AMBIGUOUS_RUNNER' } },
  })
  expect(await run(...add, '--runner', runnerId, '--profile', 'missing')).toMatchObject({
    code: 1,
    value: { error: { code: 'PROFILE_NOT_FOUND' } },
  })
  expect(await run('runner', 'grant', runnerId, requestId, '--action', 'approve')).toMatchObject({
    code: 2,
    value: { error: { code: 'GRANTS_REQUIRED' } },
  })
  expect(writes).toEqual([])
  expect(await run(...add, ...target, '--fingerprint', 'old')).toMatchObject({
    code: 4,
    value: { error: { code: 'PROFILE_CHANGED', recovery: 'refresh', next: { operation: 'runner_agents' } } },
  })
  expect(writes).toEqual([
    {
      path: `/api/v2/bots/${botId}/onboarding`,
      method: 'POST',
      input: { runnerId, profile: 'codex-default', fingerprint: 'old' },
    },
  ])
})
test('CLI sends explicit grant decisions and lifecycle changes to the chosen object', async () => {
  const grant = ['runner', 'grant', runnerId, requestId, '--action']
  const path = `/api/v2/devices/${runnerId}/requests/${requestId}`
  expect(await run(...grant, 'approve', '--grants', 'device,account')).toEqual({
    code: 0,
    value: { path, method: 'PATCH', input: { action: 'approve', grants: ['device', 'account'] } },
  })
  expect(await run(...grant, 'deny')).toEqual({ code: 0, value: { path, method: 'PATCH', input: { action: 'deny' } } })
  expect(await run('bot', 'agent', 'update', botId, requestId, '--action', 'pause', '--minutes', '20')).toEqual({
    code: 0,
    value: {
      path: `/api/v2/bots/${botId}/onboarding/${requestId}`,
      method: 'PATCH',
      input: { action: 'pause', minutes: 20 },
    },
  })
})

test('CLI targets device, link, and Agent lifecycle separately', async () => {
  expect(await run('runner', 'update', '--runner', 'macbook-pro', '--action', 'scan')).toEqual({
    code: 0,
    value: { path: `/api/v2/devices/${runnerId}`, method: 'PATCH', input: { action: 'scan' } },
  })
  expect(await run('bot', 'runner', 'update', 'atlas', runnerId, '--action', 'resume')).toEqual({
    code: 0,
    value: { path: `/api/v2/bots/${botId}/runners/${runnerId}`, method: 'PATCH', input: { action: 'resume' } },
  })
  expect(await run('bot', 'agent', 'update', 'atlas', requestId, '--action', 'default')).toEqual({
    code: 0,
    value: { path: `/api/v2/bots/${botId}/onboarding/${requestId}`, method: 'PATCH', input: { action: 'default' } },
  })
  expect(await run('runner', 'update', runnerId, '--action', 'rotate')).toMatchObject({
    code: 2,
    value: { error: { code: 'INVALID_INPUT' } },
  })
  expect(writes).toHaveLength(3)
})
