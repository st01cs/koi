import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import type { AssignmentMode, AssignmentStatus as Status } from '../../../../packages/operations/activity.ts'
import { type Actor, type Bot, Client } from '../../../../packages/sdk/index.ts'
import { defaults } from '../model.ts'
import { Current, type Lang, Language } from '../ui.tsx'
import { AssignmentStatus } from './AssignmentStatus.tsx'
import activity from './panels/activity.tsx'
import delivery from './panels/delivery.tsx'

const admin: Actor = { id: 'human', type: 'human', name: 'Lin', role: 'admin', capabilities: [], status: 'active' }
const bot: Bot = {
  id: 'bot',
  username: 'atlas',
  name: 'Atlas',
  kind: 'ordinary',
  state: 'active',
  role: 'member',
  maintainerIds: [],
  version: 1,
  description: '',
  template: 'blank',
}
const project = { id: 'alpha', key: 'A', name: 'Alpha', statuses: [], transitions: {} }
const noop = () => {}
const scope = {
  actor: admin,
  actors: [admin, { ...admin, type: 'bot' as const, id: bot.id, name: bot.name }],
  project,
  loc: defaults,
  issues: [],
  sprints: [],
  go: noop,
  refresh: noop,
  create: noop,
  openIssue: noop,
  notify: noop,
}

function panel(assignmentMode: AssignmentMode, level: number, lang: Lang = 'zh', canEdit = true) {
  const client = new Client({ workspace: 'local', version: 'v2' })
  const cache = new QueryClient()
  cache.setQueryData(['local', '/bots/bot/activity?projectId=alpha'], {
    assignmentMode,
    level,
    dailyCreates: 7,
    schedules: [],
    checks: [],
    wakes: [],
    flows: [],
  })
  return renderToStaticMarkup(
    <QueryClientProvider client={cache}>
      <activity.Component
        {...scope}
        bot={bot}
        client={client}
        canManage
        admin={canEdit}
        t={(zh, en) => (lang === 'zh' ? zh : en)}
      />
    </QueryClientProvider>,
  )
}

it('shows the saved project mode and daily limit without opting pending work into a run', () => {
  const html = panel('execute', 2)
  for (const label of ['仅通知', '自动接单', '自动接单并执行', '需后台授权', '可能产生费用'])
    expect(html).toContain(label)
  expect(html).toMatch(/<input[^>]*assignment-mode-execute[^>]*checked/)
  expect(html).toMatch(/<input[^>]*name="creates"[^>]*value="7"/)
  expect(html).toContain('assignment-include-pending')
  expect(html).not.toMatch(/<input[^>]*assignment-include-pending[^>]*checked/)
  expect(panel('accept', 1, 'en')).toContain('without starting a run')
  expect(panel('notify', 1)).toMatch(/<input[^>]*assignment-include-pending[^>]*disabled/)
  const readOnly = panel('execute', 2, 'en', false)
  expect(readOnly).toContain('Auto-accept and run')
  expect(readOnly).not.toContain('assignment-save')
})

it('requires explicit level changes instead of silently raising the ceiling', () => {
  for (const [mode, minimum] of [
    ['accept', 1],
    ['execute', 2],
  ] as const) {
    const invalid = panel(mode, minimum - 1, 'en')
    expect(invalid).toContain(`requires L${minimum}`)
    expect(invalid).toMatch(/<button[^>]*assignment-save[^>]*disabled/)
    expect(panel(mode, minimum)).not.toMatch(/<button[^>]*assignment-save[^>]*disabled/)
  }
})

function thread(
  reason: string,
  changes: Partial<Status> = {},
  lang: Lang = 'zh',
  assignment: 'pending' | 'accepted' = 'pending',
  version: 'v1' | 'v2' = 'v2',
) {
  const client = new Client({ workspace: 'local', version })
  const cache = new QueryClient()
  const issue = { id: 'issue', version: 3, assignment, assigneeId: bot.id }
  cache.setQueryData(['local', '/issues/issue/assignment-status', bot.id, 3], {
    status: 'waiting',
    reason,
    botId: bot.id,
    ...changes,
  })
  return renderToStaticMarkup(
    <QueryClientProvider client={cache}>
      <Language.Provider value={lang}>
        <Current.Provider value={{ ...scope, client }}>
          <AssignmentStatus issue={issue} />
        </Current.Provider>
      </Language.Provider>
    </QueryClientProvider>,
  )
}

it('shows a single current reason and does not present pickup as a running task', () => {
  const queued = thread('AWAITING_PICKUP', { status: 'queued' }, 'en')
  expect(queued.match(/data-testid="assignment-status"/g)).toHaveLength(1)
  expect(queued).toContain('Queued')
  expect(queued).toContain('No run has started')
  expect(thread('NOT_READY', { botId: 'previous' })).toBe('')
  expect(thread('NOT_READY', { status: 'idle' })).toBe('')
  expect(thread('NOT_READY', {}, 'zh', 'accepted')).toBe('')
  expect(thread('NOT_READY', {}, 'zh', 'pending', 'v1')).toBe('')
  expect(thread('private debug message')).not.toContain('private debug message')
})

it.each([
  ['ASSIGN_ONLY', '仅分配，未请求开始', 'No start requested'],
  ['TOO_EARLY', '等待计划开始时间', 'scheduled start time'],
  ['ACTIVITY_DENIED', '未获自主活动授权', 'Activity denied'],
  ['EXECUTION_STOPPED', '执行已停止', 'Execution stopped'],
  ['CAPABILITY_REQUIRED', '缺少工作项所需的能力', 'Missing a required capability'],
  ['NOT_READY', '尚未就绪', 'not ready'],
  ['NO_CONFIGURATION', '暂无执行配置', 'No execution configuration'],
  [
    'BACKGROUND_PLATFORM_DISABLED',
    '开启后台执行，然后在 Runner Desktop 重新批准并核对本机额度',
    'Enable background runs, then approve again and check the local quota in Runner Desktop',
  ],
  ['BACKGROUND_DENIED', '后台执行条件未满足', 'Background execution unavailable'],
  ['BACKGROUND_PERMISSION_REQUIRED', '未批准后台执行', 'Background permission missing'],
  ['BACKGROUND_QUOTA_ZERO', '本机后台额度为 0', 'Local background quota is zero'],
  ['BACKGROUND_QUOTA_EXHAUSTED', '今日后台额度已用尽', 'Local background quota exhausted'],
  ['BACKGROUND_RESOURCE_BLOCKED', '本机资源策略', 'Local resource policy'],
  ['BUDGET_EXHAUSTED', '预算已用完', 'Budget exhausted'],
  ['AT_CAPACITY', '等待空闲槽位', 'free slot'],
  ['DEVICE_OFFLINE', 'Runner 离线', 'Runner offline'],
  ['CHECKING', '正在检查接单条件', 'Checking assignment'],
  ['MANUAL_DISPATCH', '已有手动调度', 'manual dispatch'],
])('explains %s in both languages', (reason, zh, en) => {
  expect(thread(reason)).toContain(zh)
  expect(thread(reason, {}, 'en')).toContain(en)
})

it('requires feedback for rework in Bot delivery and keeps approval separate', () => {
  const cache = new QueryClient()
  const client = new Client({ workspace: 'local', version: 'v2' })
  const submission = {
    id: 'current',
    kind: 'submission',
    actorId: bot.id,
    issueId: 'issue',
    createdAt: '',
    data: { status: 'open', revision: 2 },
  }
  cache.setQueryData(['local', admin.id, '/bots/bot/delivery?projectId=alpha'], {
    records: [submission, { ...submission, id: 'stale', data: { status: 'open', revision: 1 } }],
    runs: [],
    stops: [],
    issues: [{ id: 'issue', revision: 2 }],
  })
  const html = renderToStaticMarkup(
    <QueryClientProvider client={cache}>
      <delivery.Component {...scope} bot={bot} client={client} canManage admin t={(_, en) => en} />
    </QueryClientProvider>,
  )
  expect(html).toMatch(/<button[^>]*disabled[^>]*delivery-changes-current/)
  expect(html).toContain('delivery-approve-current')
  expect(html).not.toContain('delivery-approve-stale')
})
