import { z } from 'zod'
import type { Issue, RecordItem, Run } from '../sdk/index.ts'
import { unsafeHomeText } from './home.ts'
import type { AddOperation } from './index.ts'

const id = z.uuid().toLowerCase()
const text = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine((s) => !unsafeHomeText(s))
const version = z.int().positive()
const feedbackText = (limit: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(limit)
    .transform((value) => (unsafeHomeText(value) ? '[redacted]' : value))
const feedbackRefs = z.array(feedbackText(2048)).max(100)
export const reworkContext = z.strictObject({
  submissionId: id,
  reviewId: id,
  version,
  source: z.strictObject({ runId: id, digest: z.string().regex(/^[a-f0-9]{64}$/) }).optional(),
  comment: feedbackText(16000),
  summary: feedbackText(16000),
  artifacts: feedbackRefs,
  evidence: feedbackRefs,
  limitations: feedbackText(16000).optional(),
})
const proof = { credential: z.string().min(32).max(128) }
const route = { agentId: id, bindingId: id }
const ref = { ref: z.string().min(1) }
const run = { runId: id }
const target = { tool: z.string().regex(/^[\w.:-]{1,100}$/), target: text }
export const intent = z.object({
  intent: z.enum(['assign', 'request', 'schedule']),
  version,
  notBefore: z.iso.datetime({ offset: true }).optional(),
})
export const control = z.object({
  scope: z.enum(['workspace', 'project', 'bot', 'agent', 'binding', 'device', 'activity', 'run']),
  targetId: id,
  action: z.enum(['stop', 'resume']),
  reason: text,
})
export const guidance = z.object({ message: text, delivery: z.enum(['live', 'checkpoint']).default('live') })
export const receipt = z.object({ guidanceId: id, status: z.enum(['received', 'adopted', 'declined']) })
export const permission = z.object({ ...target, reason: text, risk: text, minutes: z.int().min(1).max(60), toId: id })
export const decision = z.strictObject({ ...target, version, decision: z.enum(['once', 'run', 'deny', 'revoke']) })
export const consumption = z.object({ ...target, version, requestId: id })
export const portable = z.object({
  baseline: text,
  fileIds: z.array(id).min(1).max(12),
  tests: text,
  remaining: text,
  next: text,
  external: z.enum(['none', 'confirmed', 'unknown']),
})
export const switchPlan = z.object({ ...route, reason: text })
export const continuation = z.object({
  checkpointId: id,
  baseline: text,
  files: z
    .array(z.object({ id, digest: z.string().regex(/^[a-f0-9]{64}$/) }))
    .min(1)
    .max(12),
})
export const reconciliation = z.object({
  helperId: id,
  decision: z.enum(['accepted', 'discarded', 'resolved']),
  reason: text,
})
export type DeliveryView = {
  issues: Pick<Issue, 'id' | 'key' | 'title' | 'assignment' | 'revision' | 'version'>[]
  runs: Run[]
  records: RecordItem[]
  stops: { scope: string; targetId: string }[]
}
export function registerDelivery(add: AddOperation) {
  add('delivery list', 'Bot delivery history / Bot 交付记录', 'GET', '/bots/:botId/delivery', {
    botId: id,
    projectId: id.optional(),
  })
  add('delivery intent', 'Assign, request or schedule / 分配、请求或安排执行', 'POST', '/bots/:botId/delivery/:ref', {
    botId: id,
    ...ref,
    ...intent.shape,
  })
  add(
    'delivery control',
    'Stop or release a scope / 停止或恢复范围',
    'POST',
    '/delivery/control',
    control.shape,
    'extended',
  )
  add('delivery guide', 'Send guidance / 发送执行指导', 'POST', '/runs/:runId/guide', { ...run, ...guidance.shape })
  add('delivery decide', 'Decide scoped tool access / 审批工具权限', 'POST', '/delivery/approvals/:requestId', {
    requestId: id,
    ...decision.shape,
  })
  add(
    'delivery switch',
    'Approve checkpoint target / 确认接续目标',
    'POST',
    '/delivery/checkpoints/:checkpointId/switch',
    { checkpointId: id, ...switchPlan.shape },
  )
  add('delivery start', 'Start or continue on a device / 开工或接续', 'POST', '/issues/:ref/start', {
    ...ref,
    ...route,
    ...proof,
    version: version.optional(),
    scope: z.enum(['read', 'write']).optional(),
    primaryId: id.optional(),
    continuation: continuation.optional(),
  })
  const runner = { ...run, ...proof }
  for (const action of ['heartbeat', 'suspend', 'resume', 'cancel', 'finish'] as const)
    add(`delivery ${action}`, `${action} Bot run / Bot 执行`, 'POST', `/runs/:runId/${action}`, {
      ...runner,
      reason: text.optional(),
      summary: text.optional(),
      status: z.enum(['succeeded', 'failed']).optional(),
      artifacts: z.array(text).optional(),
    })
  add(
    'delivery checkpoint',
    'Save progress and persisted files / 保存检查点与文件',
    'POST',
    '/runs/:runId/checkpoint',
    { ...runner, summary: text, portable: portable.optional(), artifacts: z.array(text).optional() },
  )
  add('delivery submit', 'Submit latest revision / 交付最新修订', 'POST', '/runs/:runId/submit', {
    ...runner,
    summary: text,
    content: z.unknown().optional(),
    revision: version,
    reviewerId: id,
    artifacts: z.array(text).optional(),
    evidence: z.array(text).optional(),
  })
  add('delivery acknowledge', 'Confirm receipt or adoption / 确认收到或采纳', 'POST', '/runs/:runId/acknowledge', {
    ...runner,
    ...receipt.shape,
  })
  add('delivery reconcile', 'Reconcile helper result / 处理辅助结果', 'POST', '/runs/:runId/reconcile', {
    ...runner,
    ...reconciliation.shape,
  })
  add('delivery request', 'Request tool access / 申请工具权限', 'POST', '/runs/:runId/tool-request', {
    ...runner,
    ...permission.shape,
  })
  add('delivery consume', 'Use a scoped grant / 使用限权授权', 'POST', '/runs/:runId/tool-use', {
    ...runner,
    ...consumption.shape,
  })
}
