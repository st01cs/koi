import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { Client } from './index.ts'

const workspace = randomUUID()
const client = new Client({ baseUrl: 'https://example.test', workspace })
const capabilities = {
  apiVersion: 'v2',
  identityModel: 'bot',
  stage: 'preflight',
  capabilities: ['upgrade-preview'],
  legacyWrites: false,
}
afterEach(() => {
  vi.unstubAllGlobals()
})
it.each([
  new Response('Not found', { status: 404 }),
  Response.json({ ...capabilities, identityModel: 'agent' }),
  Response.json({ ...capabilities, capabilities: [] }),
  Response.json({ ...capabilities, apiVersion: 'v1' }),
])('does not request a plan or fall back on an incompatible server', async (response) => {
  const fetch = vi.fn().mockResolvedValue(response)
  vi.stubGlobal('fetch', fetch)
  await expect(client.upgradePlan()).rejects.toMatchObject({ code: 'API_VERSION_UNSUPPORTED' })
  expect(fetch).toHaveBeenCalledOnce()
  expect(fetch).toHaveBeenCalledWith(
    'https://example.test/api/v2/capabilities',
    expect.objectContaining({ headers: expect.objectContaining({ 'X-Koi-Api-Version': 'v2' }) }),
  )
})
it('rejects invalid plan IDs before sending credentials', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  await expect(client.verifyUpgradePlan('123&workspace=other')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  expect(fetch).not.toHaveBeenCalled()
})
