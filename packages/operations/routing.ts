import { z } from 'zod'
import { chatResultSchema } from './chat.ts'
import type { AddOperation } from './index.ts'

const id = z.uuid()
const name = z.string().trim().min(1).max(100)
const symbol = z.string().regex(/^[\w.:-]{1,100}$/)
const slots = z.int().min(1).max(64)

import { deviceChange, engine, modelName, profile, repositoryAlias } from './onboarding.ts'

export { deviceChange }

const mode = z.enum(['scratch', 'worktree', 'checkout'])
const list = z.array(symbol).max(100)
const secret = z.string().min(32).max(128)
export const connection = z.strictObject({
  provider: symbol,
  engine,
  models: z.array(modelName).min(1).max(100),
  auth: z.enum(['local', 'apiKey']),
  secretRef: id.optional(),
  endpoint: z
    .string()
    .regex(/^https:\/\/[a-zA-Z0-9.-]+(:\d{1,5})?(\/[\w./-]*)?$/)
    .max(300)
    .optional(),
  slots: slots.default(1),
  share: z.boolean().default(false),
})
export const connectionState = z.strictObject({ state: z.enum(['active', 'expired', 'revoked']) })
const agentFields = {
  name,
  connectionId: id,
  model: modelName,
  enabled: z.boolean(),
  responsibility: z.string().max(500),
  capabilities: list,
  tools: list,
  skills: list,
  labels: list,
  issueTypes: list,
  mode: mode,
  priority: z.int().min(0).max(100),
  slots: slots,
  timeoutMinutes: z.int().min(1).max(1440),
}
export const agent = z.strictObject({
  ...agentFields,
  enabled: agentFields.enabled.default(true),
  responsibility: agentFields.responsibility.default(''),
  capabilities: list.default([]),
  tools: list.default([]),
  skills: list.default([]),
  labels: list.default([]),
  issueTypes: list.default([]),
  mode: mode.default('scratch'),
  priority: agentFields.priority.default(0),
  slots: slots.default(1),
  timeoutMinutes: agentFields.timeoutMinutes.default(60),
})
export const manualAgent = agent.extend({ runnerId: id, manualProfile: repositoryAlias.optional() })
export const revision = z.strictObject({
  ...z.object(agentFields).partial().shape,
  version: z.int().positive(),
  restoreVersion: z.int().positive().optional(),
})
export const budget = z.strictObject({ dailyRuns: z.int().min(0).max(100000), slots })
export const deviceRegistration = z.strictObject({
  name,
  purpose: z.enum(['personal', 'shared', 'dedicated', 'temporary']),
  trust: z.int().min(0).max(4).default(0),
  slots: slots.default(1),
})
const browserHash = z.string().regex(/^[a-f0-9]{64}$/)
export const browserRegistration = deviceRegistration.extend({
  purpose: z.enum(['personal', 'shared']),
  browserChallenge: browserHash,
})
export const browserPair = z.discriminatedUnion('step', [
  z.strictObject({ step: z.literal('review'), reviewProof: browserHash }),
  z.strictObject({ step: z.literal('cancel'), reviewProof: browserHash }),
  z.strictObject({
    step: z.literal('confirm'),
    verifier: browserHash,
    ownerId: id,
    alias: name,
    purpose: browserRegistration.shape.purpose,
  }),
])
export const pair = z.strictObject({ pairCode: secret })
export const backgroundBlock = z.strictObject({
  agentId: id,
  reason: z.enum([
    'BACKGROUND_PERMISSION_REQUIRED',
    'BACKGROUND_QUOTA_ZERO',
    'BACKGROUND_QUOTA_EXHAUSTED',
    'BACKGROUND_RESOURCE_BLOCKED',
  ]),
})
export const report = z.strictObject({
  credential: secret,
  accepting: z.boolean(),
  isolated: z.boolean(),
  engines: z.array(engine).max(4),
  chatResult: chatResultSchema.optional(),
  homeSync: z
    .array(z.strictObject({ agentId: id, revision: z.int().nonnegative(), state: z.enum(['synced', 'conflict']) }))
    .max(200)
    .optional(),
  approvedAgents: z.array(id).max(200).optional(),
  backgroundBlocks: z.array(backgroundBlock).max(200).optional(),
  backgroundAgents: z.array(id).max(200).optional(),
  profiles: z.array(profile).max(100).optional(),
  scannedAt: z.iso.datetime().optional(),
  paused: z.boolean().optional(),
  repositories: z.array(repositoryAlias).max(100).optional(),
  runnerVersion: name.optional(),
  supportsRework: z.boolean().optional(),
  supportsExactRestore: z.boolean().optional(),
  tools: list,
  modes: z.array(mode).max(3),
  approved: z.array(id).max(10000),
  slots,
  os: symbol,
  arch: symbol,
})
export const binding = z.strictObject({
  agentId: id,
  runnerId: id,
  projectId: id,
  slots: slots.default(1),
  days: z.int().min(1).max(90).default(7),
})
export const bindingState = z.strictObject({ state: z.enum(['active', 'paused', 'revoked']) })
export const preference = z.strictObject({
  mode: z.enum(['Auto', 'Preferred', 'Required']).default('Auto'),
  agentId: id.optional(),
  engine: engine.optional(),
  model: modelName.optional(),
  runnerId: id.optional(),
  projectId: id.optional(),
  ref: name.optional(),
})

export function registerRouting(add: AddOperation) {
  const bot = { botId: id }
  const root = '/bots/:botId'
  add(
    'agent list',
    'Agent configurations, revisions and limits / 查看配置与限额',
    'GET',
    root + '/routing',
    bot,
    'extended',
  )
  add(
    'route preview',
    'Preview eligible routes without dispatch / 只读路由预览',
    'GET',
    root + '/route',
    { ...bot, ...preference.shape },
    'extended',
  )
  add(
    'model connect',
    'Register a model connection reference / 登记模型连接',
    'POST',
    root + '/connections',
    { ...bot, ...connection.shape },
    'extended',
  )
  add(
    'model update',
    'Change connection status / 更新连接状态',
    'PATCH',
    root + '/connections/:id',
    { ...bot, id, ...connectionState.shape },
    'extended',
  )
  add(
    'agent configure',
    'Configure a Bot Agent / 新建执行配置',
    'POST',
    root + '/agents',
    { ...bot, ...manualAgent.shape },
    'extended',
  )
  add(
    'agent revise',
    'Revise or restore a configuration / 修订或恢复配置',
    'PATCH',
    root + '/agents/:id',
    { ...bot, id, ...revision.shape },
    'extended',
  )
  add(
    'budget set',
    'Set daily starts and concurrency / 设置每日启动及并发上限',
    'PUT',
    root + '/budget',
    { ...bot, ...budget.shape },
    'extended',
  )
  add(
    'binding create',
    'Authorize a project binding / 授权项目绑定',
    'POST',
    root + '/bindings',
    { ...bot, ...binding.shape },
    'extended',
  )
  add(
    'binding update',
    'Pause, enable or revoke a binding / 更新绑定',
    'PATCH',
    root + '/bindings/:id',
    { ...bot, id, ...bindingState.shape },
    'extended',
  )
  add('device list', 'List owned devices / 查看设备', 'GET', '/devices', {}, 'extended')
  add(
    'device register',
    'Issue a one-time pairing code / 签发配对码',
    'POST',
    '/devices',
    deviceRegistration.shape,
    'cli',
  )
  add(
    'device update',
    'Rotate or revoke device access / 轮换或撤销设备',
    'PATCH',
    '/devices/:id',
    { id, ...deviceChange.shape },
    'cli',
  )
  add('device pair', 'Exchange a single-use code / 设备配对', 'POST', '/devices/:id/pair', { id, ...pair.shape }, 'cli')
  add(
    'device report',
    'Report local controls and consent / 上报设备授权',
    'POST',
    '/devices/:id/report',
    { id, ...report.shape },
    'cli',
  )
}
