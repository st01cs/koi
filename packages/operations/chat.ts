import type { ContentDocument } from '../contracts/visual.ts'
import { z } from 'zod'
import type { AddOperation } from './index.ts'
import { modelName } from './onboarding.ts'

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
const content = z.unknown().optional()
const testFailureReason = z.enum([
  'network',
  'startup',
  'response',
  'changed',
  'runtime',
  'timeout',
  'denied',
  'failed',
])
export type TestFailureReason = z.infer<typeof testFailureReason>
export const chatResultSchema = z.union([
  z.strictObject({ id, text: text.trim().min(1), content }),
  z.strictObject({ id, error: z.enum(['denied', 'failed', 'timeout']), reason: testFailureReason.optional() }),
])
export type ChatResult = z.infer<typeof chatResultSchema>
export type ChatJob = {
  id: string
  botId: string
  agentId: string
  profile: string
  fingerprint: string
  engine: string
  model: string
  prompt: string
  visual?: boolean
  visualDisabled?: string[]
  test: boolean
  expiresAt: string
}
export function textOnlyPrompt(prompt: string) {
  return /纯文本|只用一句话|不要(?:画图|图表|可视化)|仅文字|\b(?:plain text|text only|no (?:charts?|graphs?|visuals?))\b/i.test(
    prompt,
  )
}
export const liveTestPrompt = 'Reply with exactly OK. Do not use any tools or access files.'
export const testAgent = z.strictObject({
  confirm: z.boolean().refine((confirmed) => confirmed, 'Explicit confirmation required'),
})
export type ChatJobStatus = 'queued' | 'running' | 'passed' | 'failed' | 'expired'
export type ChatAgent = { agentId: string; name: string; model: string; isDefault: boolean }
export const sendMessage = z.strictObject({
  agentId: id.optional(),
  model: modelName.optional(),
  run: z
    .boolean()
    .optional()
    .describe('Request one potentially billable reply for this message only. Requires explicit consent.'),
  text: text.optional(),
  content,
  previousReportId: id.optional(),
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
  content,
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
  content?: ContentDocument
  contentDeferred?: boolean
  previousReportId?: string | null
  state: 'streaming' | 'background' | 'stopped' | 'complete' | 'withdrawn'
  replyTo: string | null
  resolved: boolean
  version: number
  wakeIds: string[]
  card: Card | null
  issueIds: string[]
  position: number
  jobStatus?: ChatJobStatus | null
  expiresAt?: string | null
}
export type ChatFeed = { items: ChatMessage[]; cursor: number; more: boolean }
export type ChatPreview = { confirmation: string; audienceIds: string[]; duplicates: number }
export function registerChat(add: AddOperation) {
  const test = '/bots/:botId/onboarding/:agentId/test'
  add('agent test-status', 'Read the last test without running a model / 查看最近测试，不调用模型', 'GET', test, {
    botId: id,
    agentId: id,
  })
  add(
    'agent test',
    'Request one isolated test only with explicit consent. May incur charges / 明确同意后执行一次隔离测试，可能计费',
    'POST',
    test,
    { botId: id, agentId: id, ...testAgent.shape },
    'rest',
  )
  const room = { conversationId: id }
  const root = '/conversations'
  const messages = root + '/:conversationId/messages'
  const message = messages + '/:messageId'
  add(
    'chat agents',
    'Available Agents for one message / 查看本条消息可用的 Agent',
    'GET',
    root + '/:conversationId/agents',
    { ...room, botId: id },
  )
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
  // OpenAPI uses the first matching operation. The CLI/MCP variant below cannot trigger model use.
  add(
    'chat request',
    'Send a message. Only run:true requests a potentially billable Bot reply / 仅 run:true 调用模型，可能计费',
    'POST',
    messages,
    {
      ...room,
      ...sendMessage.shape,
    },
    'rest',
  )
  add('chat send', 'Send a message, reply or live card / 发送消息、回复或卡片', 'POST', messages, {
    ...room,
    ...sendMessage.omit({ run: true, agentId: true, model: true }).shape,
  })
  add(
    'chat change',
    'Stream, stop, retry, edit, withdraw or resolve a thread / 更新回复、撤回消息或解决线程',
    'PATCH',
    message,
    { ...room, messageId: id, ...changeMessage.shape },
  )
  add('chat content', 'Read a message content revision / 查看消息内容修订', 'GET', message + '/content', {
    ...room,
    messageId: id,
    revision: z.int().positive().optional(),
  })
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
