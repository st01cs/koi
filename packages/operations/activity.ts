import { z } from 'zod'
import type { AddOperation } from './index.ts'

const scope = { projectId: z.uuid() }
const reason = z.string().trim().min(1).max(240)
const hour = z.int().min(0).max(23)
const calendar = { hour, minute: z.int().min(0).max(59) }
export const cadence = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('interval'), minutes: z.int().min(1).max(10080) }),
  z.strictObject({ type: z.literal('once'), at: z.iso.datetime({ offset: true }) }),
  z.strictObject({ type: z.literal('daily'), ...calendar }),
  z.strictObject({ type: z.literal('weekly'), ...calendar, weekday: z.int().min(0).max(6) }),
  z.strictObject({
    type: z.literal('cron'),
    expression: z
      .string()
      .regex(/^(?:[0-5]?\d|\*|\*\/(?:[1-9]|[1-5]\d)) (?:[01]?\d|2[0-3]|\*) \* \* [0-6*]$/)
      .describe('minute hour * * weekday; Sunday=0; supports */n minutes'),
  }),
])
export const policy = z.strictObject({
  ...scope,
  level: z.int().min(0).max(4),
  dailyCreates: z.int().min(0).max(100).default(0),
})
export const schedule = z.strictObject({
  ...scope,
  task: z.enum(['heartbeat', 'blocked', 'review']),
  cadence,
  zone: z.string().min(1).max(64),
  window: z.strictObject({ start: hour, end: hour }).optional(),
  dailyLimit: z.int().min(1).max(1440),
  maxSeconds: z.int().min(1).max(60).default(5),
  missed: z.enum(['skip', 'once']).default('once'),
})
export const control = z.strictObject({ action: z.enum(['pause', 'resume', 'now']) })
export const wake = z.strictObject({
  issueId: z.uuid(),
  priority: z.enum(['normal', 'low', 'urgent']).default('normal'),
})
export const response = z.strictObject({
  wakeId: z.uuid(),
  action: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('ack') }),
    z.strictObject({ type: z.literal('draft'), title: reason }),
    z.strictObject({ type: z.literal('request'), toId: z.uuid(), reason }),
    z.strictObject({
      type: z.literal('create'),
      title: reason,
      reason,
      additionalTitles: z.array(reason).max(19).default([]),
    }),
  ]),
})
export const resume = z.strictObject({ reason })
export const flow = z.strictObject({
  primaryId: z.uuid(),
  stages: z
    .array(
      z.strictObject({
        agentIds: z.array(z.uuid()).min(1).max(4),
        retries: z.int().min(0).max(2).default(0),
        condition: z.enum(['always', 'has-blockers', 'has-children']).default('always'),
        confirm: z.boolean().default(false),
      }),
    )
    .min(1)
    .max(6),
})
export const confirm = z.strictObject({ stage: z.int().min(0).max(5), reason })
export type Schedule = z.infer<typeof schedule>
export type Stage = z.infer<typeof flow>['stages'][number]
export type Overview = {
  level: number
  dailyCreates: number
  schedules: {
    id: string
    spec: Schedule
    enabled: boolean
    nextAt: string | null
    lastResult: string | null
    lastAt: string | null
    used: number
  }[]
  checks: { id: string; task: string; result: string; count: number; createdAt: string }[]
  wakes: {
    id: string
    source: string
    issueId: string | null
    state: string
    chainId: string | null
    sourceId: string
    parentId: string | null
    actorId: string
    depth: number | null
    rounds: number | null
    derived: number | null
    idle: number | null
    reason: string | null
    dueAt: string
    merged: number
    runId: string | null
  }[]
  flows: { primaryId: string; stage: number; state: string; stages: Stage[]; results: string[] }[]
}
export function registerActivity(add: AddOperation) {
  const bot = { botId: z.uuid() }
  const root = '/bots/:botId/activity'
  add(
    'activity list',
    'Inspect schedules, checks and wakes / 查看自主活动',
    'GET',
    root,
    { ...bot, ...scope },
    'extended',
  )
  add(
    'activity policy',
    'Set autonomy ceiling / 设置自治上限',
    'PUT',
    root + '/policy',
    { ...bot, ...policy.shape },
    'extended',
  )
  add(
    'activity schedule',
    'Schedule bounded checks / 安排限额检查',
    'POST',
    root + '/schedules',
    { ...bot, ...schedule.shape },
    'extended',
  )
  add(
    'activity control',
    'Pause, resume or check now / 暂停、恢复或立即检查',
    'POST',
    root + '/schedules/:id',
    { ...bot, id: z.uuid(), ...control.shape },
    'extended',
  )
  add(
    'activity wake',
    'Request an issue check / 请求检查工作项',
    'POST',
    root + '/wake',
    { ...bot, ...wake.shape },
    'extended',
  )
  add(
    'activity respond',
    'Handle a wake as its recipient / 处理唤醒',
    'POST',
    root + '/respond',
    { ...bot, ...response.shape },
    'extended',
  )
  add(
    'activity resume',
    'Authorize chain recovery / 授权恢复因果链',
    'POST',
    root + '/chains/:id/resume',
    { ...bot, id: z.uuid(), ...resume.shape },
    'extended',
  )
  add(
    'activity flow',
    'Plan helper stages for a primary run / 编排辅助执行',
    'POST',
    root + '/flow',
    { ...bot, ...flow.shape },
    'extended',
  )
  add(
    'activity confirm',
    'Confirm an orchestration stage / 确认编排节点',
    'POST',
    root + '/flow/:id/confirm',
    { ...bot, id: z.uuid(), ...confirm.shape },
    'extended',
  )
}
