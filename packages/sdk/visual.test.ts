import { afterEach, expect, it, vi } from 'vitest'
import { Client, type ContentDocument } from './index.ts'

const client = new Client({ baseUrl: 'https://example.test', workspace: 'space' })
afterEach(() => vi.unstubAllGlobals())

it('AC-VIS-13 repairs at most twice, then validates the local fallback without publishing', async () => {
  const content: ContentDocument = {
    blocks: [
      { type: 'text', text: 'intro' },
      { type: 'visual', source: 'unknown', summary: '3 open' },
      { type: 'text', text: 'next' },
    ],
  }
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe('https://example.test/api/v2/visual/validate')
    const { content } = JSON.parse(String(init.body))
    return content.blocks[1].type === 'text'
      ? Response.json({ content, summary: 'intro\n\n3 open\n\nnext' })
      : Response.json(
          { error: { code: 'INVALID_CONTENT', message: 'bad source', details: { path: 'blocks.1.source' } } },
          { status: 400 },
        )
  })
  vi.stubGlobal('fetch', fetch)
  const repair = vi.fn(async () => 'still invalid')
  const result = await client.visualValidate(content, repair)
  expect(repair).toHaveBeenCalledTimes(2)
  expect(result.content.blocks).toEqual([
    { type: 'text', text: 'intro' },
    { type: 'text', text: '3 open' },
    { type: 'text', text: 'next' },
  ])
  expect(content.blocks[1]?.type).toBe('visual')
})

it('AC-VIS-14 does not turn authorization failures into fallback content or retry publication', async () => {
  const fetch = vi.fn(async () => Response.json({ error: { code: 'FORBIDDEN' } }, { status: 403 }))
  vi.stubGlobal('fetch', fetch)
  const content: ContentDocument = { blocks: [{ type: 'text', text: 'intro' }] }
  await expect(client.submitContent({ conversationId: 'room' }, content, 'once')).rejects.toMatchObject({
    code: 'FORBIDDEN',
  })
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    'https://example.test/api/v2/conversations/room/messages',
    expect.objectContaining({
      body: JSON.stringify({ content }),
      headers: expect.objectContaining({ 'Idempotency-Key': 'once', 'X-Workspace-Id': 'space' }),
    }),
  )
})
