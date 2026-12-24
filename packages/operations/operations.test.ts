import { afterAll, beforeAll, expect, test } from 'vitest'
import Fastify from 'fastify'
import { z } from 'zod'
import { Client } from '../sdk/index.ts'
import { catalog, execute, operation } from './index.ts'

const api = Fastify()
let client: Client
const path = '/bots/:botId/files/:fileId'
const ids = { botId: z.string(), fileId: z.string() }
api.get('/api/v1' + path, async (req) => ({ params: req.params, query: req.query }))
api.patch('/api/v1' + path, async (req) => ({
  params: req.params,
  body: req.body,
  key: req.headers['idempotency-key'],
}))
beforeAll(async () => {
  client = new Client({ baseUrl: await api.listen({ host: '127.0.0.1', port: 0 }) })
})
afterAll(async () => {
  await api.close()
})

test('route parameters are encoded separately and omitted from both query and body', async () => {
  const params = { botId: 'atlas', fileId: 'docs/a?b#c' }
  const read = operation('file read', 'Read', 'GET', path, { ...ids, q: z.string() })
  const write = operation('file edit', 'Edit', 'PATCH', path, { ...ids, version: z.int() })
  expect(await execute(client, read, { ...params, q: 'a&b' })).toEqual({ params, query: { q: 'a&b' } })
  expect(await execute(client, write, { ...params, version: 3, idempotencyKey: 'retry' })).toEqual({
    params,
    body: { version: 3 },
    key: 'retry',
  })
  await expect(execute(client, read, { ...params, fileId: '..', q: 'x' })).rejects.toMatchObject({
    code: 'INVALID_INPUT',
  })
})

test('v2 catalogs isolate legacy identities, Bot secrets, and REST-only workspace creation', () => {
  const names = (version: 'v1' | 'v2', tier: 'core' | 'extended' | 'cli') => catalog(version, tier).map((op) => op.name)
  expect(names('v1', 'cli')).toContain('agent create')
  expect(names('v1', 'cli')).not.toContain('bot create')
  expect(names('v1', 'cli')).not.toContain('automation permissions')
  expect(names('v2', 'core')).toEqual(expect.arrayContaining(['bot get', 'bot list', 'member list', 'issue claim']))
  expect(names('v2', 'core')).not.toContain('bot update')
  expect(names('v2', 'extended')).toEqual(expect.arrayContaining(['bot create', 'bot update']))
  expect(names('v2', 'extended')).not.toContain('bot token')
  expect(names('v2', 'cli')).toContain('bot token')
  expect(names('v2', 'extended')).toEqual(
    expect.arrayContaining([
      'automation history',
      'automation create',
      'automation revise',
      'automation archive',
      'automation retry',
      'automation settings',
      'automation permissions',
      'automation status',
    ]),
  )
  expect(names('v2', 'cli')).not.toContain('workspace create')
  for (const hidden of [
    'agent create',
    'agent token',
    'identity update',
    'runner bind',

    'github list',
    'webhook list',
  ])
    expect(names('v2', 'cli')).not.toContain(hidden)
})
