import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import type { ChatJobStatus, TestFailureReason } from '../../../../packages/operations/chat.ts'
import type { Home } from '../../../../packages/operations/home.ts'
import type { Project } from '../../../../packages/sdk/index.ts'
import type { BotPanelProps } from '../bots/panel.ts'
import { backgroundGuidance, routingReasons } from '../bots/routingReasons.ts'
import { idempotencyKey } from '../idempotency.ts'
import { Notice, useAction, useGet, useText } from '../ui.tsx'
import { ScopeSummary } from './Environment.tsx'
import type { Agent, Runner } from './model.ts'
import { allowsProject, projectScopeOf } from './scope.ts'

function LocalApproval() {
  const t = useText()
  return (
    <div>
      {t(
        '请设备所有者在 Runner 桌面端的 Agents 页核对账号和项目，授权已过期时先重新申请。如需自动执行，可一次确认工作项和后台执行权限，并在额度为零时设置账号初始额度。保存额度不等于批准。使用独立 CLI 时，请在本机运行：',
        'In Runner desktop, open Agents and review the account and projects. Request approval again if expired. For automatic execution, confirm work and background access together and optionally set an initial account quota when zero. Saving quota does not grant approval. For the standalone CLI, run locally:',
      )}
      <div>
        <code>koi-runner approve</code>
      </div>
    </div>
  )
}
export function Repair({ agent }: { agent: Pick<Agent, 'ready' | 'reason'> }) {
  const t = useText()
  if (agent.ready) return null
  if (agent.reason === 'LOCAL_APPROVAL_REQUIRED')
    return (
      <div className="r-note">
        <LocalApproval />
      </div>
    )
  const fixes: Record<string, string> = {
    DEVICE_OFFLINE: t('重新连接 Runner。', 'Reconnect the Runner.'),
    ACCOUNT_UNAVAILABLE: t('在设备上登录后重新扫描。', 'Sign in on the device, then rescan.'),
    PROFILE_CHANGED: t(
      '配置已变。核对新账号后，先解除旧 Agent，再重新接入并授权。',
      'Review the changed account, detach the old Agent and add it again to grant new access.',
    ),
    PROFILE_MISSING: t('请在设备上恢复工具并重新扫描。', 'Restore the tool on the device and rescan.'),
    PAUSED: t('检查 Agent、关联、空间及本机暂停状态。', 'Check Agent, link, workspace and local pauses.'),
    DRAINING: t('正在等待解除，如需继续请取消等待。', 'Draining. Cancel the drain to continue.'),
    DEVICE_REFUSED: t('请在设备上恢复接单。', 'Resume accepting work on the device.'),
    ISOLATION_REQUIRED: t('核对隔离能力与信任等级。', 'Review isolation support and trust level.'),
    BOT_UNAVAILABLE: t('Bot 尚未启用，需由空间管理员启用。', 'A workspace admin must enable this Bot.'),
    CONNECTION_UNAVAILABLE: t('检查账号授权及模型连接。', 'Check account access and the model connection.'),
    AGENT_DISABLED: t('请在高级配置中启用 Agent。', 'Enable the Agent in advanced settings.'),
  }
  return (
    <p className="r-note">
      {fixes[agent.reason ?? ''] ?? t('请检查权限、容量和路由预览。', 'Check permissions, capacity and route preview.')}
    </p>
  )
}
export function Checks({
  agent,
  d,
  showRepair = true,
}: {
  showRepair?: boolean
  agent: Pick<Agent, 'profile' | 'ready' | 'reason' | 'homeSync'>
  d: Runner | undefined
}) {
  const t = useText()
  const profile = d?.report?.profiles?.find((p) => p.key === agent.profile)
  const unknown = t('待验证', 'Unverified')
  const sync = {
    pending: t('等待设备同步', 'Waiting for device sync'),
    synced: t('已同步', 'Synced'),
    conflict: t('同步冲突，请检查本机副本与 Bot 文件', 'Conflict. Check the local copy and Bot files.'),
  }
  return (
    <div className="w-stack">
      <div className="r-fields">
        <span>Runner · {!d ? unknown : d.online ? t('在线', 'Online') : t('离线', 'Offline')}</span>
        <span>
          {t('基础检查', 'Local checks')} · {profile?.status === 'ready' ? t('通过', 'Passed') : unknown}
        </span>
        <span data-testid="agent-home-sync">Bot Home · {agent.homeSync ? sync[agent.homeSync] : unknown}</span>
        <span>
          {t('账号授权', 'Account access')} · {agent.ready ? t('已确认', 'Confirmed') : unknown}
        </span>
      </div>
      {showRepair && <Repair agent={agent} />}
    </div>
  )
}
export function WorkStatus({ agent, projects }: { agent: Agent; projects: Project[] }) {
  const t = useText()
  const scope = projectScopeOf(agent)
  const checkBackground =
    agent.background && agent.capabilities.work && !agent.dailyExceeded && !agent.capabilities.autonomous
  const pending = agent.bindings?.some((b) => !b.approved) || (!agent.bindings && !agent.capabilities.work)
  return (
    <div className="r-note" data-testid="agent-work-setup">
      <ScopeSummary source={agent} projects={projects} testId="agent-current-scope" />
      {!!agent.bindings?.length && (
        <div className="w-row wrap">
          {agent.bindings.map((b) => (
            <span className="r-status" key={b.bindingId} data-ready={b.approved}>
              {b.projectKey} ·{' '}
              {b.approved ? t('本机已批准', 'Approved locally') : t('待本机批准', 'Awaiting local approval')}
            </span>
          ))}
        </div>
      )}
      {agent.ready &&
        scope.type !== 'none' &&
        (checkBackground ? <div>{backgroundGuidance(t)}</div> : pending && <LocalApproval />)}
    </div>
  )
}
export function Capabilities({ agent }: { agent: Agent }) {
  const t = useText()
  const labels = {
    chat: t('聊天', 'Chat'),
    work: t('处理工作项', 'Work items'),
    code: t('编写代码', 'Write code'),
    test: t('运行测试', 'Run tests'),
    push: t('提交代码', 'Push code'),
    autonomous: t('自主工作', 'Autonomous work'),
  }
  return (
    <div className="r-capabilities" data-testid="agent-capabilities">
      {(Object.keys(labels) as (keyof typeof labels)[]).map((key) => {
        const ready = agent.capabilities[key]
        const fix =
          key === 'work' && !agent.manual && projectScopeOf(agent).type === 'none'
            ? t('仅聊天 · 请配置项目', 'Chat only · Select projects')
            : key === 'autonomous'
              ? t('检查后台授权', 'Check background access')
              : key === 'push'
                ? t('检查推送权限', 'Review push access')
                : ['test', 'code'].includes(key) && !agent.repository
                  ? t('关联仓库', 'Map a repository')
                  : t('检查环境与路由', 'Check environment and route')
        return (
          <div key={key} data-testid={`capability-${key}`} data-ready={ready}>
            <b>{labels[key]}</b>
            <small className="r-status" data-ready={ready}>
              {ready ? t('已就绪', 'Ready') : fix}
            </small>
          </div>
        )
      })}
    </div>
  )
}
type Preview = {
  selected: { name: string; agentId: string; bindingId: string; configVersion: number } | null
}

export function Readiness({
  agent,
  d,
  project,
  workspace,
  preview,
}: {
  agent: Agent
  d: Runner | undefined
  project: Project | undefined
  workspace: string | undefined
  preview: Preview | undefined
}) {
  const t = useText()
  const unknown = t('待验证', 'Unverified')
  const ready = t('已就绪', 'Ready')
  const reasons = routingReasons(t)
  const scanAge = d?.report?.scannedAt ? Date.now() - Date.parse(d.report.scannedAt) : undefined
  function blocker() {
    if (!d) return unknown
    if (!d.online || agent.reason === 'DEVICE_OFFLINE') return reasons.DEVICE_OFFLINE ?? unknown
    if (d.lastSeen && Date.now() - Date.parse(d.lastSeen) >= 120000)
      return t('心跳已过期，请刷新。', 'Stale heartbeat. Refresh to check the Runner.')
    if (scanAge !== undefined && !(scanAge >= -120000 && scanAge <= 7 * 86400000))
      return t('扫描已过期，请重新扫描。', 'Stale scan. Rescan the Runner.')
    if (!agent.ready) return reasons[agent.reason ?? ''] ?? unknown
    if (!project) return t('请选择项目', 'Select a project')
    if (!agent.bindings) return unknown
    if (!allowsProject(agent, project.id, workspace))
      return t('检查项目权限与本机批准', 'Check project access and local approval')
    if (!agent.capabilities.work) return t('检查工作环境', 'Check work environment')
    if (!preview) return unknown
    const route = preview.selected
    if (!route) return t('检查权限与容量', 'Check permissions and capacity')
    if (
      route.agentId !== agent.agentId ||
      route.configVersion !== agent.version ||
      !allowsProject(agent, project.id, workspace, route.bindingId)
    )
      return unknown
    return null
  }
  function background() {
    if (!agent.background || agent.manual) return t('未启用', 'Disabled')
    if (agent.dailyExceeded) return t('已达平台每日上限', 'Platform daily limit reached')
    if (agent.backgroundReason) return reasons[agent.backgroundReason] ?? unknown
    return agent.capabilities.autonomous ? ready : unknown
  }
  const blocked = blocker()
  return (
    <div className="r-note" data-testid="agent-readiness" role="status">
      {project?.key ?? t('当前项目', 'Current project')} · {t('工作项', 'Work items')} · {blocked ?? ready}
      {!blocked && (
        <div>
          {t('后台执行', 'Background')} · {background()}
        </div>
      )}
    </div>
  )
}

type TestTarget = { agent: Agent; d: Runner | undefined; reload: () => void }

export function Diagnostics({ agent, d, props, reload }: TestTarget & { props: BotPanelProps }) {
  const { t, client, bot, go, project } = props
  const [open, setOpen] = useState(false)
  const path = `/bots/${bot.id}`
  const home = useGet<Home>(client, open ? path + '/home' : '')
  const params = new URLSearchParams({ mode: 'Required', agentId: agent.agentId })
  if (project) params.set('projectId', project.id)
  const preview = useGet<Preview>(client, open ? path + '/route?' + params : '')
  return (
    <details className="r-card" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary data-testid="agent-diagnostics">{t('诊断', 'Diagnostics')}</summary>
      {open && (
        <div className="w-stack r-body">
          <Readiness
            agent={agent}
            d={d}
            project={project}
            workspace={client.workspace}
            preview={preview.error || preview.isFetching ? undefined : preview.data}
          />
          <small>{t('前三项只读，不调用模型、不创建工作。', 'Checks 1 to 3 never run a model or create work.')}</small>
          <h3>1 · {t('静态检查', 'Static checks')}</h3>
          <div>
            Bot Home · {home.data?.items.length ?? '—'} {t('个文件', 'files')} · {bot.name} · v{agent.version}
          </div>
          <h3>2 · {t('环境', 'Environment')}</h3>
          <Checks agent={agent} d={d} showRepair={false} />
          <h3>
            3 · {t('路由预览', 'Route preview')} · {project?.name ?? bot.name}
          </h3>
          <div>
            {preview.data
              ? (preview.data.selected?.name ??
                t('暂不可派发，请检查权限与容量。', 'Not dispatchable. Check permissions and capacity.'))
              : '…'}
          </div>
          <Notice
            error={home.error || preview.error}
            retry={() => {
              void home.refetch()
              void preview.refetch()
            }}
          />
          <h3>4 · {t('真实测试', 'Live test')}</h3>
          <LiveTest {...props} {...{ agent, d, reload }} />
          <div className="w-row wrap">
            <button type="button" className="w-btn" onClick={() => go({ botTab: 'home' })}>
              {t('检查文件', 'Inspect files')}
            </button>
            <button
              type="button"
              className="w-btn"
              disabled={bot.state !== 'active'}
              onClick={() => go({ botTab: 'chat' })}
            >
              {t('打开聊天', 'Open chat')}
            </button>
          </div>
        </div>
      )}
    </details>
  )
}

export function LiveTest({
  agent,
  d,
  bot,
  client,
  admin,
  refresh,
  notify,
  reload,
}: TestTarget & Pick<BotPanelProps, 'bot' | 'client' | 'admin' | 'refresh' | 'notify'>) {
  const t = useText(),
    action = useAction()
  const path = `/bots/${bot.id}/onboarding/${agent.agentId}/test`
  const labels = {
    untested: t('未测试', 'Untested'),
    queued: t('排队中', 'Queued'),
    running: t('测试中', 'Running'),
    passed: t('通过', 'Passed'),
    failed: t('失败', 'Failed'),
    expired: t('已过期', 'Expired'),
  }
  const reasons: Record<TestFailureReason, string> = {
    network: t('网络连接失败', 'Network connection failed'),
    startup: t('执行引擎启动失败', 'The engine could not start'),
    response: t('模型未按要求回复 OK', 'The model did not reply with OK'),
    changed: t('本地配置已变更', 'Local configuration changed'),
    runtime: t('执行引擎运行出错', 'The engine encountered a runtime error'),
    timeout: t('测试超时', 'The test timed out'),
    denied: t('无权执行测试', 'Permission to run the test was denied'),
    failed: t('未提供具体原因', 'No further details available'),
  }
  const pending = (status: string | undefined) => status === 'queued' || status === 'running'
  const query = useQuery({
    queryKey: [client.workspace, path, agent.version, agent.model],
    queryFn: () => client.get<{ status: ChatJobStatus | 'untested'; reason?: TestFailureReason }>(path),
    refetchInterval: (q) => (pending(q.state.data?.status) ? 3000 : false),
    staleTime: 0,
  })
  const status = query.data?.status
  function enableBot() {
    if (!admin || bot.state !== 'draft') return
    void action.run(async () => {
      try {
        await client.patch(`/bots/${bot.id}`, { version: bot.version, state: 'active' }, idempotencyKey())
        notify(
          t(
            'Bot 已启用。请等待本机批准后手动测试。',
            'Bot enabled. Wait for local approval, then run the test manually.',
          ),
        )
      } finally {
        refresh()
        reload()
      }
    })
  }
  function run() {
    if (
      !d ||
      !confirm(
        t(
          `确认使用 ${d.name} 上的 ${agent.name}（${agent.engine} / ${agent.model}）执行一次隔离测试？将实际调用模型，可能产生费用。`,
          `Run one isolated test using ${agent.name} on ${d.name} (${agent.engine} / ${agent.model})? This calls a real model and may incur charges.`,
        ),
      )
    )
      return
    void action.run(async () => {
      try {
        await client.v2('POST', path, { confirm: true }, idempotencyKey())
      } finally {
        await query.refetch()
      }
    })
  }
  return (
    <div className="w-stack">
      <div className="w-row wrap">
        <span className="w-grow" data-testid="agent-test-status" role="status">
          {t('真实测试', 'Live test')} · {status ? labels[status] : '…'}
          {status === 'failed' && query.data?.reason && ` · ${reasons[query.data.reason]}`}
        </span>
        {admin && bot.state === 'draft' && (
          <button
            type="button"
            className="w-btn"
            data-testid="agent-enable-bot"
            disabled={action.busy}
            onClick={enableBot}
          >
            {t('启用 Bot', 'Enable Bot')}
          </button>
        )}
        <button
          className="w-btn"
          type="button"
          data-testid="agent-test"
          disabled={
            bot.state !== 'active' ||
            !agent.capabilities.chat ||
            !d?.online ||
            !status ||
            pending(status) ||
            action.busy ||
            !!query.error
          }
          onClick={run}
        >
          {t('测试执行（可能计费）', 'Run test (may incur charges)')}
        </button>
      </div>
      <Notice error={action.error || query.error} retry={() => void query.refetch()} />
    </div>
  )
}
