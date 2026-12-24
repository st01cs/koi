import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import type { ChatJobStatus } from '../../../../packages/operations/chat.ts'
import type { Home } from '../../../../packages/operations/home.ts'
import type { BotPanelProps } from '../bots/panel.ts'
import { idempotencyKey } from '../idempotency.ts'
import { Notice, useAction, useGet, useText } from '../ui.tsx'
import type { Agent, Runner } from './model.ts'

export function Repair({ agent }: { agent: Pick<Agent, 'ready' | 'reason'> }) {
  const t = useText()
  if (agent.ready) return null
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
    LOCAL_APPROVAL_REQUIRED: t(
      '请设备所有者在本机运行 koi-runner approve，确认授权后刷新。',
      'Ask the owner to run koi-runner approve locally, then refresh.',
    ),
    ISOLATION_REQUIRED: t('核对隔离能力与信任等级。', 'Review isolation support and trust level.'),
    BOT_UNAVAILABLE: t('请在概览页检查并启用 Bot。', 'Review and enable the Bot in Overview.'),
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
}: {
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
        <span>Runner · {d?.online ? t('在线', 'Online') : t('离线', 'Offline')}</span>
        <span>
          {t('基础检查', 'Local checks')} · {profile?.status === 'ready' ? t('通过', 'Passed') : unknown}
        </span>
        <span data-testid="agent-home-sync">Bot Home · {agent.homeSync ? sync[agent.homeSync] : unknown}</span>
        <span>
          {t('账号授权', 'Account access')} · {agent.ready ? t('已确认', 'Confirmed') : unknown}
        </span>
      </div>
      <Repair agent={agent} />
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
          key === 'autonomous'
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
export function Diagnostics({ agent, d, props }: { agent: Agent; d: Runner | undefined; props: BotPanelProps }) {
  const { t, client, bot, go, project } = props
  const [open, setOpen] = useState(false)
  const path = `/bots/${bot.id}`
  const home = useGet<Home>(client, open ? path + '/home' : '')
  const params = new URLSearchParams({ mode: 'Required', agentId: agent.agentId })
  if (project) params.set('projectId', project.id)
  const preview = useGet<{ selected: { name: string } | null }>(client, open ? path + '/route?' + params : '')
  return (
    <details className="r-card" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary data-testid="agent-diagnostics">{t('诊断', 'Diagnostics')}</summary>
      {open && (
        <div className="w-stack r-body">
          <small>{t('前三项只读，不调用模型、不创建工作。', 'Checks 1 to 3 never run a model or create work.')}</small>
          <h3>1 · {t('静态检查', 'Static checks')}</h3>
          <div>
            Bot Home · {home.data?.items.length ?? '—'} {t('个文件', 'files')} · {bot.name} · v{agent.version}
          </div>
          <h3>2 · {t('环境', 'Environment')}</h3>
          <Checks agent={agent} d={d} />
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
          <LiveTest agent={agent} d={d} bot={bot} client={client} />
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
}: Pick<BotPanelProps, 'bot' | 'client'> & { agent: Agent; d: Runner | undefined }) {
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
  const pending = (status: string | undefined) => status === 'queued' || status === 'running'
  const query = useQuery({
    queryKey: [client.workspace, path, agent.version, agent.model],
    queryFn: () => client.get<{ status: ChatJobStatus | 'untested' }>(path),
    refetchInterval: (q) => (pending(q.state.data?.status) ? 3000 : false),
    staleTime: 0,
  })
  const status = query.data?.status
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
        </span>
        <button
          className="w-btn"
          type="button"
          data-testid="agent-test"
          disabled={
            !agent.capabilities.chat || !d?.online || !status || pending(status) || action.busy || !!query.error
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
