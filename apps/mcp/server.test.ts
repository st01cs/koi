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
