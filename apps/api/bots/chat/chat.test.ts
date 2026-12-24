import { expect, test } from 'vitest'
import { z } from 'zod'
import {
  changeMessage,
  chatResultSchema,
  registerChat,
  sendMessage,
  testAgent,
} from '../../../../packages/operations/chat.ts'
import { catalog, operation } from '../../../../packages/operations/index.ts'
import { describe } from '../../spec.ts'
import { register, transition } from './index.ts'

const live = {
  id: 'reply',
  actorId: 'author',
  state: 'streaming',
  version: 2,
  text: 'Partial',
  replyTo: 'parent',
  resolved: false,
  recordId: null,
  wakeIds: ['recipient'],
} as const
const streaming = { ...live, wakeIds: [...live.wakeIds] }
test('interrupt fences late chunks; only the author can restart an empty stream', () => {
  const stopped = transition(streaming, { action: 'stop', version: 2 }, 'recipient')
  expect(stopped.state).toBe('stopped')
  const current = { ...streaming, state: 'stopped' as const, version: 3 }
  expect(() => transition(current, { action: 'append', version: 2, text: 'late' }, 'author')).toThrow('CHAT_STALE')
  expect(() => transition(current, { action: 'retry', version: 3 }, 'recipient')).toThrow('CHAT_AUTHOR_REQUIRED')
  expect(transition(current, { action: 'retry', version: 3 }, 'author')).toMatchObject({
    state: 'streaming',
    text: null,
  })
})
test('withdrawal removes content, card and wake targets. It cannot be edited back', () => {
  const original = { ...streaming, state: 'complete' as const, recordId: 'record', text: null }
  const hidden = transition(original, { action: 'withdraw', version: 2 }, 'author')
  expect(hidden).toMatchObject({ state: 'withdrawn', text: null, recordId: null, wakeIds: [] })
  expect(() =>
    transition({ ...original, state: 'withdrawn' }, { action: 'edit', version: 2, text: 'again' }, 'author'),
  ).toThrow('CHAT_STALE')
  expect(() => transition(original, { action: 'resolve', version: 2 }, 'author')).toThrow('CHAT_INVALID_TRANSITION')
})
test('every chat route has a strict operation and only the REST message schema exposes execution', () => {
  const routes: string[] = []
  register((method, path) => {
    routes.push(method + ' ' + path)
  })
  const tools: string[] = []
  registerChat((...args) => {
    const op = operation(...args)
    tools.push(op.method + ' ' + op.path)
    expect(z.toJSONSchema(op.input, { io: 'input' }).additionalProperties).toBe(false)
  })
  const messages = '/conversations/:conversationId/messages'
  expect(tools.sort()).toEqual([...routes, 'POST ' + messages].sort())
  expect(describe('POST', messages).requestBody?.content['application/json'].schema.properties).toHaveProperty('run')
  expect(changeMessage.safeParse({ action: 'append', text: 'a' }).success).toBe(false)
  expect(changeMessage.safeParse({ action: 'approve', version: 1 }).success).toBe(false)
})

test('ordinary messages never opt into paid execution, and a test cannot carry a caller prompt', () => {
  expect(sendMessage.parse({ text: 'hello' }).run).toBeUndefined()
  expect(sendMessage.parse({ text: 'hello', run: true }).run).toBe(true)
  expect(sendMessage.safeParse({ text: 'hello', run: 'true' }).success).toBe(false)
  expect(testAgent.safeParse({}).success).toBe(false)
  expect(testAgent.safeParse({ confirm: false }).success).toBe(false)
  expect(testAgent.safeParse({ confirm: true, prompt: 'read a file' }).success).toBe(false)
  expect(testAgent.safeParse({ confirm: true }).success).toBe(true)
})

test('device results accept one reply or a safe error code, not diagnostics or target overrides', () => {
  const id = '0df166ab-9a9d-4c7f-aa60-5b1993bec95d'
  expect(chatResultSchema.safeParse({ id, text: 'OK' }).success).toBe(true)
  expect(chatResultSchema.safeParse({ id, error: 'denied' }).success).toBe(true)
  for (const payload of [
    { text: ' ' },
    { text: 'x'.repeat(16001) },
    { error: 'raw trace' },
    { error: 'failed', text: 'OK' },
    { text: 'OK', botId: id },
  ]) {
    expect(chatResultSchema.safeParse({ id, ...payload }).success).toBe(false)
  }
})

test('MCP and CLI can send ordinary messages and inspect diagnostics, never authorize a model call', () => {
  for (const tier of ['core', 'extended', 'cli'] as const) {
    const tools = catalog('v2', tier)
    expect(tools.find((t) => t.name === 'agent test' || t.name === 'chat request')).toBeUndefined()
    expect(tools.find((t) => t.name === 'agent test-status')).toBeDefined()
    const send = tools.find((t) => t.name === 'chat send')!
    const input = { conversationId: '0df166ab-9a9d-4c7f-aa60-5b1993bec95d', text: 'hello' }
    expect(send.input.safeParse(input).success).toBe(true)
    expect(send.input.safeParse({ ...input, run: true }).success).toBe(false)
  }
})
