import { afterAll, beforeAll, expect, test } from 'vitest'
import Fastify from 'fastify'
import { remote } from './server.ts'
import { connect } from './client.ts'

const api = Fastify()
api.get('/api/v1/me', async (req, reply) => {
  if (!['Bearer first', 'Bearer second'].includes(req.headers.authorization ?? ''))
    return reply.code(401).send({ error: { code: 'INVALID_CREDENTIAL' } })
  return {
    actor: { id: req.headers.authorization === 'Bearer first' ? 'a' : 'b' },
    workspace: { id: req.headers['x-workspace-id'] },
  }
})
api.post('/api/v1/issues/:ref/claim', async (_req, reply) =>
  reply.code(409).send({ error: { code: 'ALREADY_ASSIGNED', message: 'Assigned' } }),
)
api.post('/api/v1/runs/:id/checkpoint', async (req) => ({ data: req.body, key: req.headers['idempotency-key'] }))
const caps = {
  apiVersion: 'v2',
  identityModel: 'bot',
  stage: 'live',
  capabilities: ['bots', 'upgrade-preview'],
  legacyWrites: true,
}
const botId = '95d68798-7b6e-4769-ac53-0ffc05e04771'
api.get('/api/v2/capabilities', async (req) =>
  req.headers['x-workspace-id'] === 'frozen'
    ? { ...caps, stage: 'preflight', capabilities: ['upgrade-preview'] }
    : caps,
)
api.get('/api/v2/me', async (req) => ({
  actor: { id: 'human' },
  workspace: { id: req.headers['x-workspace-id'], botModel: true },
}))
api.post('/api/v2/visual/validate', async (_req, reply) =>
  reply
    .code(400)
    .send({ error: { code: 'INVALID_CONTENT', message: 'invalid', details: { path: 'blocks.0.source' } } }),
)
api.get('/api/v2/projects', async () => ({ items: [] }))
api.post('/api/v2/bots', async (req) => ({ ...(req.body as object), id: botId, version: 1 }))
api.patch('/api/v2/issues/:ref', async (req) => ({
  input: req.body,
  key: req.headers['idempotency-key'],
  version: req.headers['x-koi-api-version'],
  model: req.headers['x-koi-identity-model'],
}))
api.post('/api/v2/issues/:ref/claim', async (_req, reply) =>
  reply.code(409).send({ error: { code: 'ALREADY_ASSIGNED', message: 'Assigned' } }),
)
let app: ReturnType<typeof remote>, url: string
const env = { API_TOKEN: 'first', WORKSPACE_ID: 'w', API_URL: '' }
beforeAll(async () => {
  env.API_URL = await api.listen({ host: '127.0.0.1', port: 0 })
  app = remote(env.API_URL)
  url = `${await app.listen({ host: '127.0.0.1', port: 0 })}/mcp`
})
afterAll(async () => {
  await app.close()
  await api.close()
})
test.each(['stdio', 'http'])(
  '%s tools use scoped public SDK and preserve conflicts',
  async (mode) => {
    const client = await connect(env, mode === 'http' ? url : undefined)
    try {
      const names = (await client.listTools()).tools.map((t) => t.name)
      expect(names).toEqual(
        expect.arrayContaining(['discover', 'issue_claim', 'work_context', 'run_resume', 'work_submit']),
      )
      expect(names).not.toContain('agent_token')
      expect(names).not.toContain('bot_list')
      const result = await client.callTool({ name: 'whoami', arguments: {} })
      expect(result.structuredContent).toEqual({ actor: { id: 'a' }, workspace: { id: 'w' } })
      const checkpoint = await client.callTool({
        name: 'work_checkpoint',
        arguments: { runId: 'abc', summary: 'saved', idempotencyKey: 'once' },
      })
      expect(checkpoint.structuredContent).toEqual({ data: { summary: 'saved' }, key: 'once' })
      const error = await client.callTool({ name: 'issue_claim', arguments: { ref: 'ABC-1' } })
      expect(error).toMatchObject({
        isError: true,
        structuredContent: { error: { code: 'ALREADY_ASSIGNED', recovery: 'choose_other_work', retryable: false } },
      })
    } finally {
      await client.close()
    }
  },
  15000,
)
test('HTTP rejects missing credentials, untrusted browser origins and invalid credentials', async () => {
  expect((await fetch(url)).status).toBe(401)
  expect((await fetch(url, { headers: { Origin: 'https://invalid.example' } })).status).toBe(403)
  expect((await fetch(url, { headers: { Authorization: 'Bearer invalid', 'X-Workspace-Id': 'w' } })).status).toBe(401)
  const mismatch = await fetch(url, {
    headers: { Authorization: 'Bearer first', 'X-Workspace-Id': 'w', 'X-Koi-Api-Version': 'v2' },
  })
  expect(mismatch.status).toBe(409)
  expect(await mismatch.json()).toMatchObject({ error: { code: 'API_VERSION_UNSUPPORTED' } })
  const other = await connect({ ...env, WORKSPACE_ID: 'w2', API_TOKEN: 'second' }, url)
  try {
    expect((await other.callTool({ name: 'whoami', arguments: {} })).structuredContent).toEqual({
      actor: { id: 'b' },
      workspace: { id: 'w2' },
    })
  } finally {
    await other.close()
  }
})

test.each(['stdio', 'http'])(
  '%s v2 tools and discovery share the configured tier and version',
  async (mode) => {
    for (const extended of [false, true]) {
      const server = mode === 'http' ? remote(env.API_URL, extended, 'v2') : undefined
      const endpoint = server && `${await server.listen({ host: '127.0.0.1', port: 0 })}/mcp`
      try {
        const client = await connect({ ...env, KOI_API_VERSION: 'v2' }, endpoint, extended)
        try {
          const names = (await client.listTools()).tools.map((t) => t.name)
          expect(names).toEqual(
            expect.arrayContaining(['bot_get', 'bot_list', 'member_list', 'issue_actions', 'issue_claim']),
          )
          expect(names).toEqual(
            expect.arrayContaining([
              'visual_discover',
              'visual_validate',
              'visual_chart',
              'chat_content',
              'record_content',
            ]),
          )
          const invalid = await client.callTool({
            name: 'visual_validate',
            arguments: { content: { blocks: [{ type: 'visual', source: 'bad', summary: '3' }] } },
          })
          expect(invalid).toMatchObject({
            isError: true,
            structuredContent: { error: { code: 'INVALID_CONTENT', details: { path: 'blocks.0.source' } } },
          })
          expect(names).not.toContain('bot_token')
          expect(names).not.toContain('workspace_create')
          expect(client.getServerVersion()?.version).toBe('2.0.0')
          expect(names).not.toContain('runner_queue')
          expect(names.includes('bot_create')).toBe(extended)
          expect(names.includes('bot_update')).toBe(extended)
          const result = await client.callTool({ name: 'discover', arguments: { operation: 'bot_get' } })
          expect(result.structuredContent).toMatchObject({
            tier: extended ? 'extended' : 'core',
            capabilities: caps,
            inputSchema: { required: ['botId'] },
            me: { actor: { id: 'human' } },
            operations: names.filter((name) => name !== 'discover'),
          })
          if (extended) {
            const bot = await client.callTool({ name: 'bot_create', arguments: { name: 'Atlas', username: 'atlas' } })
            expect(bot.structuredContent).toMatchObject({ id: botId, version: 1 })
          } else {
            const hidden = await client.callTool({ name: 'discover', arguments: { operation: 'bot_create' } })
            expect(hidden).toMatchObject({
              isError: true,
              structuredContent: {
                error: { code: 'UNKNOWN_OPERATION', message: expect.stringContaining('--extended') },
              },
            })
          }
          const edit = await client.callTool({
            name: 'issue_update',
            arguments: { ref: 'ABC-1', assigneeId: botId, version: 2, idempotencyKey: 'assign' },
          })
          expect(edit.structuredContent).toEqual({
            input: { assigneeId: botId, version: 2 },
            key: 'assign',
            version: 'v2',
            model: 'bot',
          })
          const denied = await client.callTool({ name: 'issue_claim', arguments: { ref: 'ABC-1' } })
          expect(denied).toMatchObject({
            isError: true,
            structuredContent: { error: { code: 'ALREADY_ASSIGNED', recovery: 'choose_other_work' } },
          })
        } finally {
          await client.close()
        }
      } finally {
        await server?.close()
      }
    }
  },
  15000,
)

test('v2 preflight exposes only diagnosis and never falls back to v1', async () => {
  const client = await connect({ ...env, WORKSPACE_ID: 'frozen', KOI_API_VERSION: 'v2' })
  try {
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(['capabilities', 'discover'])
    const result = await client.callTool({ name: 'discover', arguments: {} })
    expect(result).toMatchObject({
      isError: true,
      structuredContent: { error: { code: 'API_VERSION_UNSUPPORTED', recovery: 'check_version' } },
    })
  } finally {
    await client.close()
  }
})
