import Fastify from 'fastify'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { connect } from './client.ts'

const api = Fastify()
const botId = '95d68798-7b6e-4769-ac53-0ffc05e04771'
const runnerId = '08b246e3-7d20-4171-92ae-a873954182bb'
const target = { botId, runnerId, profile: 'codex-default', fingerprint: 'fp1' }
const writes: unknown[] = []
let approved = false
const env = { KOI_API_VERSION: 'v2', API_TOKEN: 'synthetic', WORKSPACE_ID: 'ws', API_URL: '' }
api.get('/api/v2/capabilities', async () => ({
  apiVersion: 'v2',
  identityModel: 'bot',
  stage: 'live',
  capabilities: ['bots'],
  legacyWrites: true,
}))
api.get('/api/v2/me', async () => ({ actor: { id: 'human' } }))
api.get('/api/v2/projects', async () => ({ items: [] }))
api.get('/api/v2/devices', async () => ({
  items: [
    {
      id: runnerId,
      name: 'laptop',
      report: {
        profiles: [
          { key: 'codex-default', fingerprint: 'fp1', engine: 'codex', auth: 'local', name: 'Local', status: 'ready' },
        ],
      },
    },
  ],
}))
api.all('/api/v2/*', async (req, reply) => {
  if ((req.body as { fingerprint?: string }).fingerprint === 'stale')
    return reply.code(409).send({ error: { code: 'PROFILE_CHANGED' } })
  writes.push({ path: req.url, method: req.method, input: req.body, key: req.headers['idempotency-key'] })
  if (approved && req.url.endsWith('/onboarding')) return { agentId: botId, created: true }
  if (req.url.endsWith('/onboarding')) return { pending: true, request: { id: 'request', required: ['device'] } }
  return req.body
})
beforeAll(async () => {
  env.API_URL = await api.listen({ host: '127.0.0.1', port: 0 })
})
afterAll(async () => {
  await api.close()
})

test('v2 MCP discovers extended onboarding without grants, credential exchanges or local overrides', async () => {
  for (const extended of [false, true]) {
    const client = await connect(env, undefined, extended)
    try {
      const names = (await client.listTools()).tools.map((t) => t.name)
      for (const tool of [
        'runner_agents',
        'runner_update',
        'bot_runner_link',
        'bot_runner_update',
        'bot_agent_add',
        'bot_agent_update',
        'bot_agent_draft',
        'bot_onboarding',
      ])
        expect(names.includes(tool), tool).toBe(extended)
      for (const hidden of [
        'runner_grant',
        'binding_create',
        'agent_configure',
        'device_pair',
        'device_update',
        'device_report',
        'device_register',
      ])
        expect(names).not.toContain(hidden)
      if (!extended) continue
      const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args })
      const schema = (await call('discover', { operation: 'bot_agent_add' })).structuredContent
      expect(schema).toMatchObject({ inputSchema: { properties: { fingerprint: { type: 'string' } } } })
      expect(schema).not.toHaveProperty('inputSchema.properties.consent')
      expect(schema).not.toHaveProperty('inputSchema.properties.directWrite')
      expect((await call('runner_agents', { runnerId })).structuredContent).toMatchObject({
        items: [{ fingerprint: 'fp1' }],
      })
      for (const extra of [
        { consent: true },
        { directWrite: true },
        { repository: '../private' },
        { credential: 'synthetic' },
      ])
        expect((await call('bot_agent_add', { ...target, ...extra })).isError).toBe(true)
      expect((await call('runner_update', { id: runnerId, action: 'rotate' })).isError).toBe(true)
      expect((await call('runner_update', { id: runnerId, action: 'resume', local: true })).isError).toBe(true)
      expect(
        (await call('bot_agent_update', { botId, agentId: runnerId, action: 'map', directWrite: true })).isError,
      ).toBe(true)
      expect(
        (await call('bot_agent_update', { botId, agentId: runnerId, action: 'map', projectId: botId })).isError,
      ).toBe(true)
      expect(writes).toEqual([])
      expect(await call('bot_agent_add', { ...target, fingerprint: 'stale' })).toMatchObject({
        isError: true,
        structuredContent: {
          error: { code: 'PROFILE_CHANGED', recovery: 'refresh', next: { operation: 'runner_agents' } },
        },
      })
      await call('runner_update', { id: runnerId, action: 'scan' })
      await call('bot_agent_draft', { ...target, step: 3 })
      const add = await call('bot_agent_add', { ...target, idempotencyKey: 'once' })
      expect(add.structuredContent).toMatchObject({
        pending: true,
        request: { id: 'request' },
        next: { action: 'await_grants' },
      })
      expect(writes).toEqual([
        { path: `/api/v2/devices/${runnerId}`, method: 'PATCH', input: { action: 'scan' } },
        {
          path: `/api/v2/bots/${botId}/onboarding/draft`,
          method: 'PUT',
          input: { runnerId, profile: 'codex-default', fingerprint: 'fp1', step: 3 },
        },
        {
          path: `/api/v2/bots/${botId}/onboarding`,
          method: 'POST',
          input: { runnerId, profile: 'codex-default', fingerprint: 'fp1' },
          key: 'once',
        },
      ])
      approved = true
      expect((await call('bot_agent_add', { ...target, idempotencyKey: 'approved-retry' })).structuredContent).toEqual({
        agentId: botId,
        created: true,
      })
      expect(writes.at(-1)).toMatchObject({
        key: 'approved-retry',
        input: { runnerId, profile: 'codex-default', fingerprint: 'fp1' },
      })
    } finally {
      await client.close()
    }
  }
}, 15000)
