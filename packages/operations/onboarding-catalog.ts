import { z } from 'zod'
import { type Client, ClientError } from '../sdk/index.ts'
import type { AddOperation, Operation } from './index.ts'
import {
  agentAction,
  decision,
  deviceChange,
  draft,
  linkAction,
  onboarding,
  profile,
  runnerLink,
  withdrawal,
} from './onboarding.ts'

export function registerOnboarding(add: AddOperation) {
  const id = z.uuid()
  const bot = { botId: id }
  const root = '/bots/:botId/onboarding'
  const runners = '/bots/:botId/runners'
  add(
    'bot onboarding',
    'Inspect linked Runners, Agent readiness, drafts and requests / 查看接入状态及申请',
    'GET',
    root,
    bot,
    'extended',
  )
  add(
    'bot runner link',
    'Link a Runner without granting access / 关联 Runner，不授予权限',
    'POST',
    runners,
    { ...bot, ...runnerLink.shape },
    'extended',
  )
  add(
    'bot runner update',
    'Pause, resume or detach a Bot link / 管理 Bot 与 Runner 的关联',
    'PATCH',
    runners + '/:runnerId',
    { ...bot, ...runnerLink.shape, ...linkAction.shape },
    'extended',
  )
  add(
    'bot agent draft',
    'Save or clear an onboarding draft / 保存或清空接入草稿',
    'PUT',
    root + '/draft',
    { ...bot, ...draft.shape },
    'extended',
  )
  add(
    'bot agent add',
    'Attach a discovered profile or request missing grants. Retry after approval / 接入配置或申请授权，获批后重试',
    'POST',
    root,
    { ...bot, ...onboarding.shape },
    'extended',
  )
  add(
    'bot agent update',
    'Manage default, mapping, pause and detach / 设置默认、映射、暂停或解除 Agent',
    'PATCH',
    root + '/:agentId',
    { ...bot, agentId: id, ...agentAction.shape },
    'extended',
  )
  add(
    'runner agents',
    'Read discovered profiles and fingerprints / 查看 Runner 发现的配置与指纹',
    'GET',
    '/devices',
    { runnerId: z.string().min(1).max(100).describe('Runner UUID or unique name') },
    'extended',
  )
  add(
    'runner update',
    'Request a scan or change platform state, not local controls / 请求扫描或管理平台状态，不能覆盖本机限制',
    'PATCH',
    '/devices/:id',
    {
      id,
      ...deviceChange.shape,
      action: deviceChange.shape.action.extract(['scan', 'rename', 'pause', 'resume', 'revoke']),
    },
    'extended',
  )
  add(
    'runner withdraw',
    'Revoke one Agent grant / 撤销单项授权',
    'PATCH',
    '/devices/:id/agents/:agentId/grants',
    { id, agentId: id, ...withdrawal.shape },
    'cli',
  )
  add(
    'runner grant',
    'Approve listed grants or deny a request / 分项授权或拒绝申请',
    'PATCH',
    '/devices/:id/requests/:requestId',
    { id, requestId: id, ...decision.shape },
    'cli',
  )
}

// Both discover and tool execution must use the same reduced schema.
export function mcpOnboarding(op: Operation): Operation | [] {
  if (op.name === 'work dispatch') return { ...op, input: op.input.omit({ manual: true, acceptPending: true }) }
  // Manual placements and direct bindings skip the request/approval flow.
  if (op.name === 'agent configure' || op.name === 'binding create') return []
  if (op.name === 'bot agent add') return { ...op, input: op.input.omit({ consent: true, directWrite: true }) }
  if (op.name === 'bot agent update')
    return {
      ...op,
      description:
        'Change default, name or lifecycle without granting new project access / 管理默认项、名称和状态，不新增项目授权',
      input: op.input
        .omit({ directWrite: true, repository: true, projectId: true, projectScope: true, mode: true })
        .extend({ action: agentAction.shape.action.exclude(['map']) }),
    }
  return op
}

export const runnerList = z.array(
  z.object({
    id: z.uuid(),
    name: z.string(),
    online: z.boolean().optional(),
    slots: z.number().optional(),
    activeRuns: z.number().optional(),
    revoked: z.boolean().optional(),
    report: z
      .object({
        os: z.string().optional(),
        arch: z.string().optional(),
        profiles: z.array(profile).optional(),
        scannedAt: z.string().optional(),
      })
      .nullish(),
  }),
)
const inventory = z.object({ items: runnerList })
export async function listRunners(client: Client) {
  const result = inventory.safeParse(await client.get('/devices'))
  if (!result.success) throw new ClientError(502, 'INVALID_RESPONSE', 'Invalid Runner inventory')
  return result.data.items
}

export function resolveRunner(items: z.infer<typeof inventory>['items'], target: string) {
  const byId = z.uuid().safeParse(target).success
  const matches = items.filter((item) => (byId ? item.id === target : item.name === target))
  if (!matches.length)
    throw new ClientError(
      404,
      'RUNNER_NOT_FOUND',
      'Check device list and specify a visible Runner ID / 请从设备列表选择 Runner',
    )
  if (matches.length > 1)
    throw new ClientError(409, 'AMBIGUOUS_RUNNER', 'Use the Runner UUID from device list / 请使用 Runner UUID')
  return matches[0]!
}

export async function runnerAgents(client: Client, target: string) {
  const runner = resolveRunner(await listRunners(client), target)
  const items = runner.report?.profiles ?? []
  return { runnerId: runner.id, scannedAt: runner.report?.scannedAt, items, total: items.length }
}

export function onboardingRepair(code: string) {
  switch (code) {
    case 'LINK_REQUIRED':
      return { operation: 'bot_runner_link', required: ['botId', 'runnerId'] }
    case 'PROFILE_MISSING':
    case 'PROFILE_NOT_FOUND':
    case 'PROFILE_CHANGED':
      return { operation: 'runner_agents', required: ['runnerId'] }
    case 'DEVICE_NOT_FOUND':
    case 'DEVICE_DEDICATED':
    case 'DEVICE_OFFLINE':
    case 'AMBIGUOUS_RUNNER':
    case 'RUNNER_NOT_FOUND':
      return { operation: 'device_list' }
    case 'ACCOUNT_UNAVAILABLE':
    case 'LOCAL_APPROVAL_REQUIRED':
    case 'REPOSITORY_DENIED':
    case 'DIRECT_WRITE_REQUIRED':
      return { action: 'contact_runner_owner', localOnly: true }
    case 'GRANT_DENIED':
    case 'REQUEST_NOT_FOUND':
    case 'AGENT_UNAVAILABLE':
    case 'LINK_DRAINING':
    case 'ENVIRONMENT_MISMATCH':
      return { operation: 'bot_onboarding', required: ['botId'] }
  }
}
