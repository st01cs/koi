import { z } from 'zod'
import { automationPermissions, botSchema } from '../sdk/index.ts'
import type { AddOperation } from './index.ts'

const bot = { botId: botSchema.shape.id }
const name = z.string().trim().min(1).max(140)
const username = z.string().trim().min(2).max(32)
const profile = {
  name,
  username,
  description: z.string().max(4000).optional(),
  maintainerIds: botSchema.shape.maintainerIds.max(50).optional(),
}

export function registerBots(add: AddOperation) {
  add(
    'automation settings',
    'Read rule identity and permissions / 查看自动化身份和项目权限',
    'GET',
    '/automation/settings',
    { projectId: z.uuid() },
    'extended',
  )
  add(
    'automation permissions',
    'Set allowed actions for project rules / 设置项目规则动作权限',
    'POST',
    '/automation/permissions',
    automationPermissions.shape,
    'extended',
  )
  add(
    'automation revise',
    'Edit rule at version / 按版本编辑规则',
    'POST',
    '/automations/:ruleId/revise',
    {
      ruleId: z.uuid(),
      version: z.int().positive(),
      name,
      trigger: z.string(),
      action: z.string(),
      targetId: z.uuid().optional(),
      value: z.string().optional(),
      condition: z.record(z.string(), z.string()).optional(),
    },
    'extended',
  )
  add(
    'automation archive',
    'Archive rule / 归档规则',
    'POST',
    '/automations/:ruleId/archive',
    { ruleId: z.uuid(), version: z.int().positive(), reason: automationPermissions.shape.reason },
    'extended',
  )
  add('automation status', 'Read pause controls / 查看自动化暂停状态', 'GET', '/automation/control', {}, 'extended')
  add('pending', 'My pending work and approvals / 待处理工作与审批', 'GET', '/pending', {
    offset: z.int().nonnegative().optional(),
    limit: z.int().positive().max(500).optional(),
  })
  add('workspace create', 'Create Bot workspace / 创建 Bot 空间', 'POST', '/workspaces', { name }, 'rest')
  add('member list', 'List humans and Bots / 查看人类和 Bot 成员', 'GET', '/members')
  add('profile username', 'Set human username / 修改人类用户名', 'PATCH', '/profile/username', { username }, 'extended')
  add('bot list', 'List ordinary Bots / 查看普通 Bot 列表', 'GET', '/bots')
  add('bot get', 'Read Bot profile and status / 查看 Bot 资料与状态', 'GET', '/bots/:botId', bot)
  add(
    'bot create',
    'Create Bot without credentials / 创建 Bot，不签发凭证',
    'POST',
    '/bots',
    {
      ...profile,
      template: name.max(64).optional(),
      state: z.enum(['draft', 'active']).optional(),
      cloneFrom: z.uuid().optional(),
    },
    'extended',
  )
  add(
    'bot update',
    'Edit Bot at version / 按版本更新 Bot',
    'PATCH',
    '/bots/:botId',
    {
      ...bot,
      ...z.object(profile).partial().shape,
      version: botSchema.shape.version,
      role: z.enum(['none', 'member', 'viewer']).optional(),
      state: botSchema.shape.state.optional(),
    },
    'extended',
  )
  add(
    'bot token',
    'Issue a Bot token / 签发 Bot 凭证',
    'POST',
    '/bots/:botId/token',
    {
      ...bot,
      scope: z.enum(['read', 'write']).optional(),
      days: z.int().positive().max(365).optional(),
    },
    'cli',
  )
  add('bot revoke', 'Revoke Bot credentials / 撤销 Bot 凭证', 'DELETE', '/bots/:botId/token', bot, 'cli')
}
