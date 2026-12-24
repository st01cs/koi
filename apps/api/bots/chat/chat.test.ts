import { expect, test } from 'vitest'
import { z } from 'zod'
import { changeMessage, registerChat } from '../../../../packages/operations/chat.ts'
import { operation } from '../../../../packages/operations/index.ts'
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
test('CLI/MCP expose the registered conversation endpoints with strict input schemas', () => {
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
  expect(tools.sort()).toEqual(routes.sort())
  expect(changeMessage.safeParse({ action: 'append', text: 'a' }).success).toBe(false)
  expect(changeMessage.safeParse({ action: 'approve', version: 1 }).success).toBe(false)
})
