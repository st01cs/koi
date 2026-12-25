import { z } from 'zod'
import {
  type Client,
  ClientError,
  capabilitiesSchema,
  type Issue,
  issueSchema,
  type Page,
  type Project,
} from '../sdk/index.ts'
import { registerActivity } from './activity.ts'
import { registerBots } from './bots.ts'
import { registerVisual } from './visual.ts'
import { registerChat } from './chat.ts'
import { registerDelivery } from './delivery.ts'
import { registerDispatch } from './dispatch.ts'
import { registerHome } from './home.ts'
import { registerMemory } from './memory.ts'
import { mcpOnboarding, onboardingRepair, registerOnboarding, runnerAgents } from './onboarding-catalog.ts'
import { registerRouting } from './routing.ts'

const text = z.string().min(1)
const id = z.string().regex(/^[A-Za-z0-9_-]+$/)
const number = z.int().nonnegative()
const object = z.record(z.string(), z.unknown())
const strings = z.array(text)
const ref = { ref: id.describe('Issue key or ID') }
const run = { runId: id }
const project = { projectId: id }
const page = { offset: number.optional(), limit: number.positive().optional() }
const scope = { projectId: id.optional(), issueId: id.optional() }
const issue = issueSchema
  .omit({
    id: true,
    key: true,
    projectId: true,
    createdAt: true,
    descriptionDoc: true,
    updatedAt: true,
    revision: true,
    ready: true,
    assignment: true,
  })
  .partial().shape
const result = {
  index: number,
  result: z.enum(['passed', 'failed', 'pending', 'waived']),
  evidence: strings.optional(),
  reason: text.optional(),
}
const summary = {
  summary: text,
  artifacts: strings.optional(),
  next: text.optional(),
  remaining: text.optional(),
  resumeRef: text.optional(),
}
const config = {
  workflows: object.optional(),
  statuses: strings.optional(),
  transitions: z.record(text, strings).optional(),
}
const record = { recordId: id }
const submit = { submissionId: id }
const reason = { reason: text }
const binding = { agentId: id, ...project, adapter: z.enum(['codex', 'claude']), requirements: strings.optional() }
const extended = 'extended'
const cli = 'cli'
export type ApiVersion = Client['version']
type Tier = 'core' | 'extended' | 'cli'
type Audience = Tier | 'rest'
export type Operation = {
  name: string
  description: string
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT'
  path: string
  input: z.ZodObject<z.ZodRawShape>
  audience: Audience
  version?: ApiVersion
  targets: string[]
}
export const operations: Operation[] = []
export function operation(
  name: string,
  description: string,
  method: Operation['method'],
  path: string,
  shape: z.ZodRawShape = {},
  audience: Audience = 'core',
): Operation {
  const targets = [...path.matchAll(/:(\w+)/g)].map((match) => match[1]!)
  const key =
    method === 'GET'
      ? {}
      : { idempotencyKey: text.max(180).optional().describe('Reuse the same key and payload when retrying a write') }
  return {
    name,
    description,
    method,
    path,
    audience,
    targets,
    input: z.strictObject({ ...shape, ...key }),
  }
}
export type AddOperation = (...args: Parameters<typeof operation>) => void
const add: AddOperation = (...args) => operations.push(operation(...args))
const legacy: AddOperation = (...args) => operations.push({ ...operation(...args), version: 'v1' })
legacy('health', 'Check API health / 服务健康检查', 'GET', '/health')
add('whoami', 'Show actor and workspace / 身份与空间', 'GET', '/me')
add('capabilities', 'Discover platform capabilities / 平台能力', 'GET', '/capabilities')
add('issue actions', 'Discover allowed actions / 可用操作', 'GET', '/issues/:ref/actions', ref)
add('brief', 'Read work brief / 工作简报', 'GET', '/brief', { projectId: id.optional(), ...page })
add('inbox', 'Read pending notifications / 收件箱', 'GET', '/inbox', { ...scope, ...page })
add('mark read', 'Read or unread notification / 标记已读或未读', 'POST', '/inbox/:recordId/read', {
  ...record,
  read: z.boolean().optional(),
})
add('work next', 'Discover eligible work without claiming / 推荐工作', 'GET', '/work/next', {
  projectId: id.optional(),
  ...page,
})
add('work context', 'Read authorized issue context and runs / 执行上下文', 'GET', '/issues/:ref/context', {
  ...ref,
  budget: number.positive().optional(),
  detail: z.enum(['brief', 'standard', 'detailed']).optional(),
  offset: number.optional(),
  since: text.optional(),
})
add('project list', 'List projects and workflows / 项目与工作流', 'GET', '/projects')
add('project create', 'Create project / 创建项目', 'POST', '/projects', { key: text, name: text })
add(
  'project update',
  'Edit project and workflow / 编辑项目及工作流',
  'PATCH',
  '/projects/:projectId',
  { ...project, name: text.optional(), ...config },
  extended,
)
add(
  'project role',
  'Set project access / 设置项目权限',
  'POST',
  '/projects/:projectId/roles',
  { ...project, actorId: id, role: z.enum(['member', 'none']) },
  extended,
)
add('actor list', 'List members and capabilities / 成员与技能', 'GET', '/actors')
add(
  'actor update',
  'Manage membership / 修改成员',
  'PATCH',
  '/actors/:actorId',
  {
    actorId: id,
    status: z.enum(['active', 'suspended']).optional(),
    role: text.optional(),
    capabilities: strings.optional(),
    reason: text.optional(),
  },
  extended,
)
add(
  'actor capacity',
  'Set work capacity / 设置容量',
  'POST',
  '/actors/:actorId/capacity',
  { actorId: id, capacity: number.max(100) },
  extended,
)
legacy(
  'agent create',
  'Create agent and reveal token once / 创建 Agent 并显示一次凭证',
  'POST',
  '/agents',
  { name: text, role: text.optional(), capabilities: strings.optional(), reason: text.optional() },
  cli,
)
legacy('identity list', 'List maintained identities / 维护的全局身份', 'GET', '/identities', {}, cli)
legacy(
  'identity update',
  'Update global profile / 更新全局身份',
  'PATCH',
  '/identities/:agentId',
  {
    agentId: id,
    name: text.optional(),
    state: z.enum(['active', 'suspended', 'archived']).optional(),
    description: text.optional(),
    addMaintainer: id.optional(),
    removeMaintainer: id.optional(),
  },
  cli,
)
legacy('agent token', 'Rotate agent token / 更换凭证', 'POST', '/agents/:agentId/token', { agentId: id }, cli)
add('issue list', 'Search issues / 搜索工作项', 'GET', '/issues', {
  ...page,
  projectId: id.optional(),
  parentId: id.optional(),
  label: text.optional(),
  field: text.optional(),
  value: text.optional(),
  sort: z.enum(['title', 'rank', 'createdAt', 'updatedAt', 'priority']).optional(),
  order: z.enum(['asc', 'desc']).optional(),
  q: text.optional(),
  status: text.optional(),
  type: text.optional(),
  priority: text.optional(),
  assigneeId: id.optional(),
  sprintId: id.optional(),
})
add('issue get', 'Read issue and version / 查看工作项及版本', 'GET', '/issues/:ref', ref)
add('issue create', 'Create issue / 创建工作项', 'POST', '/issues', { ...project, ...issue, title: text })
add('issue update', 'Edit issue at version / 按版本更新工作项', 'PATCH', '/issues/:ref', {
  ...ref,
  ...issue,
  version: number,
})
add('issue transition', 'Move issue to status / 流转工作项', 'POST', '/issues/:ref/transition', {
  ...ref,
  status: text,
  version: number.optional(),
})
add('issue delete-preview', 'Preview deletion / 预览删除', 'POST', '/issues/:ref/delete-preview', ref, extended)
add('issue delete', 'Delete issue / 删除工作项', 'DELETE', '/issues/:ref', { ...ref, confirmation: text }, extended)
add(
  'issue bulk',
  'Preview or apply bulk edits / 预览或执行批量更新',
  'POST',
  '/issues/bulk',
  { ids: strings, changes: object, dryRun: z.boolean().default(true), confirmation: text.optional() },
  extended,
)
for (const [action, label] of Object.entries({
  claim: '认领',
  accept: '接受指派',
  decline: '拒绝指派',
  release: '释放认领',
})) {
  add(`issue ${action}`, `${action} assignment / ${label}`, 'POST', `/issues/:ref/${action}`, {
    ...ref,
    version: number.optional(),
    reason: action === 'decline' ? text : text.optional(),
  })
}
add('work start', 'Start execution lease / 开始执行', 'POST', '/issues/:ref/start', {
  ...ref,
  version: number.optional(),
  claim: z.boolean().optional(),
  scope: z.enum(['read', 'write']).optional(),
})
add('run list', 'List executions / 执行列表', 'GET', '/runs', { issueId: id.optional(), ...page })
add('run get', 'Inspect run and lease / 查看执行及租约', 'GET', '/runs/:runId', run)
for (const [action, label] of Object.entries({ heartbeat: '续租', resume: '恢复', suspend: '暂停', cancel: '取消' })) {
  add(`run ${action}`, `${action} execution / ${label}`, 'POST', `/runs/:runId/${action}`, {
    ...run,
    reason: text.optional(),
  })
}
add('run finish', 'Finish execution, not workflow / 结束执行', 'POST', '/runs/:runId/finish', {
  ...run,
  summary: text.optional(),
  status: z.enum(['succeeded', 'failed']).optional(),
})
add('work checkpoint', 'Save checkpoint / 保存检查点', 'POST', '/runs/:runId/checkpoint', { ...run, ...summary })
add('work memory', 'Save issue memory / 保存工作记忆', 'POST', '/runs/:runId/memory', { ...run, ...summary })
add('work submit', 'Submit evidence and request review, not approval / 提交并请求评审', 'POST', '/runs/:runId/submit', {
  ...run,
  summary: text,
  artifacts: strings.optional(),
  evidence: strings.optional(),
  reviewerId: id.optional(),
  revision: number.optional(),
  limitations: text.optional(),
})
add('work block', 'Report blocker / 报告阻塞', 'POST', '/issues/:ref/blockers', {
  ...ref,
  ...reason,
  toId: id.optional(),
})
add('work decision', 'Request decision / 请求决策', 'POST', '/issues/:ref/decisions', {
  ...ref,
  question: text,
  options: strings.optional(),
  toId: id.optional(),
  blocking: z.boolean().optional(),
})
add('work handoff', 'Propose handoff / 提出交接', 'POST', '/issues/:ref/handoffs', { ...ref, toId: id, summary: text })
add('work approval', 'Request temporary permission / 请求临时权限', 'POST', '/issues/:ref/approvals', {
  ...ref,
  ...reason,
  permission: z.literal('waive'),
  minutes: number.optional(),
  toId: id.optional(),
})
add(
  'work resolve',
  'Resolve blocker, answer decision or respond to request / 处理阻塞或请求',
  'POST',
  '/records/:recordId/resolve',
  { ...record, answer: text.optional(), accept: z.boolean().optional() },
)
add('work revoke', 'Revoke approval / 撤销授权', 'POST', '/records/:recordId/revoke', record)
add('submission review', 'Approve or request changes / 评审交付', 'POST', '/submissions/:submissionId/review', {
  ...submit,
  decision: z.enum(['approve', 'changes']),
  complete: z.boolean().optional().describe('Approve and complete a Bot delivery atomically / 批准并完成 Bot 交付'),
  comment: text.optional(),
  verification: z.array(z.object(result)).optional(),
})
add('submission verify', 'Verify criterion / 验证验收标准', 'POST', '/submissions/:submissionId/verify', {
  ...submit,
  ...result,
})
add('comment', 'Comment on issue by key or ID / 发表评论', 'POST', '/records', {
  ...ref,
  body: text,
  mentions: strings.optional(),
})
add('record list', 'List comments, docs, sprints and records / 查询记录', 'GET', '/records', {
  ...scope,
  ...page,
  q: text.optional(),
  kind: text.optional(),
})
add('record create', 'Add doc, sprint, release, team, filter or worklog / 新增项目记录', 'POST', '/records', {
  ...scope,
  kind: z.enum(['doc', 'sprint', 'release', 'team', 'filter', 'worklog', 'comment', 'component', 'link']),
  data: object.optional(),
  content: object.optional(),
})
add('record update', 'Edit record / 更新记录', 'PATCH', '/records/:recordId', {
  ...record,
  data: object.optional(),
  content: object.optional(),
  contentVersion: number.positive().optional(),
})
add('record delete', 'Delete record / 删除记录', 'DELETE', '/records/:recordId', record, extended)
add('file download', 'Download base64 attachment / 下载附件', 'GET', '/files/:fileId', { fileId: id }, extended)
add('file upload', 'Attach base64 content / 上传附件', 'POST', '/files', {
  issueId: id,
  name: text,
  content: text,
  mime: text.optional(),
})
add('events', 'Read audit events / 读取活动记录', 'GET', '/events', {
  issueId: id.optional(),
  after: number.optional(),
  ...page,
})
add(
  'import preview',
  'Preview Jira CSV or API import / 预览导入',
  'POST',
  '/imports',
  {
    ...project,
    source: z.enum(['cloud', 'dc']),
    mode: z.enum(['csv', 'api']),
    csv: text.optional(),
    url: text.optional(),
    projectKey: text.optional(),
    mapping: object.optional(),
    email: text.optional(),
    token: text.optional(),
  },
  cli,
)
add('import list', 'List import jobs / 导入作业', 'GET', '/imports', { projectId: id.optional() }, extended)
add(
  'import report',
  'Read progress and report / 进度与报告',
  'GET',
  '/imports/:jobId',
  { jobId: id, ...page },
  extended,
)
add(
  'import lookup',
  'Find imported issue by source key / 追溯原编号',
  'GET',
  '/imports/lookup',
  { key: text },
  extended,
)
for (const [action, label] of Object.entries({
  confirm: '确认',
  pause: '暂停',
  resume: '继续',
  retry: '重试',
  enable: '启用后续自动化',
})) {
  add(
    `import ${action}`,
    `${action} import / ${label}`,
    'POST',
    `/imports/:jobId/${action}`,
    {
      jobId: id,
      ...(action === 'confirm' ? { createDraftBots: z.boolean().optional() } : {}),
      ...(action === 'retry' ? { token: text.optional(), email: text.optional() } : {}),
    },
    cli,
  )
}
legacy('runner list', 'List runners / 运行端列表', 'GET', '/runners', {}, extended)
legacy(
  'runner create',
  'Pair runner / 配对运行端',
  'POST',
  '/runners',
  { ...binding, name: text, capacity: number.optional() },
  cli,
)
legacy(
  'runner bind',
  'Add binding / 添加绑定',
  'POST',
  '/runners/:runnerId/bindings',
  { runnerId: id, ...binding },
  cli,
)
legacy(
  'runner stop',
  'Stop runner / 紧急停止',
  'POST',
  '/runners/:runnerId/stop',
  { runnerId: id, ...reason },
  extended,
)
legacy(
  'runner revoke',
  'Revoke binding / 撤销绑定',
  'POST',
  '/bindings/:bindingId/revoke',
  { bindingId: id, ...reason },
  cli,
)
legacy(
  'runner dispatch',
  'Dispatch assigned issue / 派发工作',
  'POST',
  '/dispatch',
  { issueId: id, agentId: id, requirements: strings.optional() },
  extended,
)
legacy('runner queue', 'Inspect dispatches / 派发列表', 'GET', '/dispatch', {}, extended)
add('automation list', 'List rules / 自动化规则', 'GET', '/automations', {}, extended)
add(
  'automation create',
  'Create automation rule / 创建规则',
  'POST',
  '/automations',
  {
    name: text,
    ...project,
    trigger: text,
    action: text,
    targetId: id.optional(),
    value: text.optional(),
    condition: object.optional(),
  },
  extended,
)
add(
  'automation update',
  'Toggle automation rule / 启停规则',
  'PATCH',
  '/automations/:ruleId',
  { ruleId: id, enabled: z.boolean() },
  extended,
)
add(
  'automation control',
  'Pause or resume automation / 暂停或恢复自动化',
  'POST',
  '/automation/control',
  { projectId: id.optional(), paused: z.boolean(), ...reason },
  extended,
)
add(
  'automation history',
  'Inspect automation history / 自动化历史',
  'GET',
  '/automations/history',
  { projectId: id.optional() },
  extended,
)
add(
  'automation retry',
  'Retry automation / 重试规则',
  'POST',
  '/automations/history/:historyId/retry',
  { historyId: id },
  extended,
)

add('member add', 'Add member / 添加成员', 'POST', '/members', { email: text, role: text }, cli)
add(
  'token create',
  'Issue personal token / 创建访问凭证',
  'POST',
  '/tokens',
  { scope: z.enum(['read', 'write']).optional(), days: number.optional() },
  cli,
)
legacy('agent revoke', 'Revoke token / 撤销凭证', 'DELETE', '/agents/:agentId/token', { agentId: id }, cli)
legacy('webhook list', 'List webhooks / 集成端点', 'GET', '/webhooks', {}, cli)
legacy(
  'webhook create',
  'Create webhook / 创建集成端点',
  'POST',
  '/webhooks',
  { ...project, name: text, direction: z.enum(['in', 'out']), url: text.optional(), events: strings.optional() },
  cli,
)
legacy(
  'webhook update',
  'Toggle webhook / 启停端点',
  'PATCH',
  '/webhooks/:hookId',
  { hookId: id, enabled: z.boolean() },
  cli,
)
legacy('webhook deliveries', 'Inspect deliveries / 查看投递', 'GET', '/deliveries', {}, cli)
legacy(
  'webhook replay',
  'Replay delivery / 重放投递',
  'POST',
  '/deliveries/:deliveryId/replay',
  { deliveryId: id },
  cli,
)
legacy('github list', 'List repositories / 仓库列表', 'GET', '/github', {}, cli)
legacy(
  'github create',
  'Link repository / 关联仓库',
  'POST',
  '/github',
  { ...project, repository: text, tokenEnv: text.optional() },
  cli,
)
legacy(
  'github update',
  'Toggle repository / 启停仓库',
  'PATCH',
  '/github/:linkId',
  { linkId: id, enabled: z.boolean() },
  cli,
)
legacy(
  'github sync',
  'Sync repository / 同步仓库',
  'POST',
  '/github/:linkId/sync',
  { linkId: id, issueId: id, pr: number.optional(), ref: text.optional() },
  cli,
)
legacy('github history', 'Sync history / 同步历史', 'GET', '/github/:linkId/history', { linkId: id }, cli)

for (const register of [
  registerBots,
  registerActivity,
  registerMemory,
  registerChat,
  registerVisual,
  registerDispatch,
  registerDelivery,
  registerRouting,
  registerOnboarding,
  registerHome,
])
  register((...args) => operations.push({ ...operation(...args), version: 'v2' }))

export function catalog(version: ApiVersion, tier: Tier) {
  const visible = operations.filter(
    (op) =>
      (!op.version || op.version === version) &&
      op.audience !== 'rest' &&
      (op.audience === 'core' || tier === 'cli' || op.audience === tier),
  )
  return tier === 'extended' ? visible.flatMap(mcpOnboarding) : visible
}

export async function execute(client: Client, op: Operation, params: unknown) {
  if (op.version && op.version !== client.version)
    throw new ClientError(
      409,
      'API_VERSION_UNSUPPORTED',
      op.name.startsWith('agent ')
        ? 'Use bot commands for business identities on v2. Legacy Agent calls are not translated.'
        : `${op.name} requires API ${op.version}.`,
    )
  const { idempotencyKey: key, ...input } = op.input.parse(params)
  const idempotencyKey = typeof key === 'string' ? key : undefined
  if (op.name === 'runner agents') return runnerAgents(client, String(input.runnerId))
  if (op.name === 'runner grant' && input.action === 'approve' && !input.grants)
    throw new ClientError(400, 'GRANTS_REQUIRED', 'Specify --grants device,account or project / 请明确授权项')
  if (op.name === 'file download')
    return { content: Buffer.from(await client.download(String(input.fileId))).toString('base64') }
  const path = op.path.replace(/:(\w+)/g, (_, key: string) => {
    const value = input[key]
    if (typeof value !== 'string' || !value || value === '.' || value === '..')
      throw new ClientError(400, 'INVALID_INPUT', `Invalid route parameter: ${key}`)
    return encodeURIComponent(value)
  })
  for (const target of op.targets) delete input[target]
  if (op.method === 'GET') {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(input)) query.set(key, String(value))
    return client.get(query.size ? `${path}?${query}` : path)
  }
  if (op.name === 'comment') {
    const issue = await client.get<Issue>(`/issues/${input.ref}`)
    return client.post(
      path,
      { issueId: issue.id, kind: 'comment', data: { body: input.body, mentions: input.mentions } },
      idempotencyKey,
    )
  }
  const result = await client.request(op.method, path, input, idempotencyKey)
  if (op.name === 'bot agent add' && result && typeof result === 'object' && 'pending' in result && result.pending)
    return {
      ...result,
      next: { action: 'await_grants', inspect: 'bot_onboarding', retry: 'bot_agent_add', newIdempotencyKey: true },
    }
  return result
}

export const discovery = z.strictObject({ projectId: id.optional(), ref: id.optional(), operation: text.optional() })
type WorkflowProject = Project & { workflows?: Record<string, Pick<Project, 'transitions'>> }
export async function botCapabilities(client: Client) {
  const result = capabilitiesSchema.safeParse(await client.get('/capabilities'))
  if (!result.success || result.data.stage !== 'live' || !result.data.capabilities.includes('bots'))
    throw new ClientError(
      409,
      'API_VERSION_UNSUPPORTED',
      'Requires live koi v2 with Bot support. Check /api/v2/capabilities.',
    )
  return result.data
}

export async function discover(client: Client, params: z.infer<typeof discovery>, tier: Tier) {
  const capabilities = client.version === 'v2' ? await botCapabilities(client) : await client.get('/capabilities')
  const availableOperations = catalog(client.version, tier)
  const operation = availableOperations.find(
    (o) => o.name.replaceAll(' ', '_') === params.operation?.replaceAll(' ', '_'),
  )
  if (params.operation && !operation)
    throw new ClientError(
      404,
      'UNKNOWN_OPERATION',
      tier === 'core' ? 'Unknown operation. Start MCP with --extended for configuration tools.' : 'Unknown operation',
    )
  const [me, projects, item, actions] = await Promise.all([
    client.get('/me'),
    client.get<Page<WorkflowProject>>('/projects'),
    params.ref ? client.get<Issue>(`/issues/${params.ref}`) : undefined,
    params.ref ? client.get(`/issues/${params.ref}/actions`) : undefined,
  ])
  const selected = item?.projectId ?? params.projectId
  const available = projects.items.filter((p) => !selected || p.id === selected)
  if (selected && (!available.length || (params.projectId && params.projectId !== selected)))
    throw new ClientError(404, 'NOT_FOUND', 'Project not found')
  return {
    me,
    capabilities,
    actions,
    projects: available,
    issue: item,
    transitions: item ? (available[0]?.workflows?.[item.type] ?? available[0])?.transitions[item.status] : undefined,
    tier,
    operations: availableOperations.map((o) => o.name.replaceAll(' ', '_')),
    inputSchema: operation ? z.toJSONSchema(operation.input, { io: 'input' }) : undefined,
    advisory: 'Client operations and workflow edges, not authorization. The server checks each call.',
  }
}

export function failure(e: unknown) {
  const error =
    e instanceof ClientError
      ? e
      : e instanceof z.ZodError
        ? new ClientError(
            400,
            'INVALID_INPUT',
            'Invalid input',
            e.issues.map((i) => ({ path: i.path, code: i.code })),
          )
        : new ClientError(503, 'UNAVAILABLE', 'Cannot reach API')
  const { status, code, message, details } = error
  const recovery = recover(status, code)
  const next = onboardingRepair(code)
  return {
    error: { status, code, message, details, retryable: recovery === 'retry', recovery, ...(next ? { next } : {}) },
  }
}
function recover(status: number, code: string) {
  if (['API_VERSION_UNSUPPORTED', 'BOT_UPGRADE_REQUIRED', 'LEGACY_WRITE_DISABLED'].includes(code))
    return 'check_version'
  if (status === 410 || /LEASE_EXPIRED|STALE_RUN|NOT_EXECUTOR/.test(code)) return 'stop'
  if (/BLOCKED|NOT_READY|REVIEW_REQUIRED/.test(code)) return 'request_decision'
  if (status === 401) return 'authenticate'
  if (status === 403) return 'request_permission'
  if (status === 404) return 'check_target'
  if (status === 409) return /CLAIM|ASSIGN|TAKEN/.test(code) ? 'choose_other_work' : 'refresh'
  if (status === 429 || status >= 500) return 'retry'
  return 'correct_input'
}
