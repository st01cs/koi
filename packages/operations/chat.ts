import { z } from 'zod'
import type { AddOperation } from './index.ts'

const id = z.uuid().toLowerCase()
const text = z
  .string()
  .max(16000)
  .regex(/^[^\0]*$/)
const ids = z.array(id).max(50)
export const openChat = z.strictObject({
  participantIds: ids.min(1),
  projectId: id.optional(),
  topic: text.trim().min(1).max(120).optional(),
  temporary: z.boolean().optional(),
})
export const sendMessage = z.strictObject({
  text: text.optional(),
  replyTo: id.optional(),
  mentionIds: ids.optional(),
  summon: z.boolean().optional(),
  stream: z.boolean().optional(),
  recordId: id.optional(),
})
export const changeMessage = z.strictObject({
  action: z.enum(['append', 'finish', 'stop', 'background', 'retry', 'edit', 'withdraw', 'resolve', 'reopen']),
  version: z.int().positive(),
  text: text.optional(),
})
const draft = z.strictObject({
  title: text.trim().min(1).max(1000),
  description: text.optional(),
  assigneeId: id.optional(),
  parentId: id.optional(),
})
export const conversion = z.strictObject({
  messageIds: ids.min(1),
  projectId: id,
  drafts: z.array(draft).min(1).max(10),
  confirmation: id.optional(),
})
export type Chat = {
  id: string
  participantIds: string[]
  projectId: string | null
  topic: string | null
  temporary: boolean
  cursor: number
  unread: boolean
}
export type Card = {
  id: string
  kind: 'tool_request' | 'decision' | 'approval' | 'handoff' | 'blocker'
  issueId: string
  status: string
  toId: string | null
  question: string | null
  tool: string | null
  target: string | null
  version: number | null
}
export type ChatMessage = {
  id: string
  actorId: string
  text: string | null
  state: 'streaming' | 'background' | 'stopped' | 'complete' | 'withdrawn'
  replyTo: string | null
  resolved: boolean
  version: number
  wakeIds: string[]
  card: Card | null
  issueIds: string[]
  position: number
}
export type ChatFeed = { items: ChatMessage[]; cursor: number; more: boolean }
export type ChatPreview = { confirmation: string; audienceIds: string[]; duplicates: number }
export function registerChat(add: AddOperation) {
  const room = { conversationId: id }
  const root = '/conversations'
  const messages = root + '/:conversationId/messages'
  const message = messages + '/:messageId'
  add('chat list', 'List your conversations / 查看参与的会话', 'GET', root)
  add(
    'chat open',
    'Open a private or group topic. Temporary content expires after 24h idle / 打开会话，临时内容闲置 24 小时后清除',
    'POST',
    root,
    openChat.shape,
  )
  add('chat watch', 'Read changes after cursor / 补读会话变更', 'GET', messages, {
    ...room,
    after: z.int().nonnegative().optional(),
  })
  add(
    'chat read',
    'Mark through cursor as read, not approved / 标为已读，不代表审批',
    'POST',
    root + '/:conversationId/read',
    { ...room, cursor: z.int().nonnegative() },
  )
  add('chat send', 'Send a message, reply or live card / 发送消息、回复或卡片', 'POST', messages, {
    ...room,
    ...sendMessage.shape,
  })
  add(
    'chat change',
    'Stream, stop, retry, edit, withdraw or resolve a thread / 更新回复、撤回消息或解决线程',
    'PATCH',
    message,
    { ...room, messageId: id, ...changeMessage.shape },
  )
  add(
    'chat delegate',
    'Read issue within requester and recipient grants / 按代办权限交集查看工作项',
    'GET',
    message + '/context',
    { ...room, messageId: id, issueId: id },
  )
  add(
    'chat convert',
    'Preview explicit issue drafts, then submit with confirmation / 预览工作项草稿后凭确认提交',
    'POST',
    root + '/:conversationId/convert',
    { ...room, ...conversion.shape },
  )
}
