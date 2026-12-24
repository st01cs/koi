import type { Issue } from '../../../../packages/contracts/index.ts'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, Cpu, Plus, RefreshCw, Star } from 'lucide-react'
import { useState } from 'react'
import type { BotPanelProps } from '../bots/panel.ts'
import { idempotencyKey } from '../idempotency.ts'
import { Notice, useAction } from '../ui.tsx'
import { Lifecycle, RunnerLabel, time } from './controls.tsx'
import { Capabilities, Diagnostics, Repair } from './diagnostics.tsx'
import { Environment, mapping } from './Environment.tsx'
import { type Agent, type Draft, firstStep, type Runner, type Step } from './model.ts'
import Wizard from './Wizard.tsx'

export default function AgentList(props: BotPanelProps & { advanced: () => void }) {
  const { bot, actor, client, t } = props
  const path = `/bots/${bot.id}/onboarding`
  const [step, setStep] = useState<Step>()
  const query = useQuery({
    queryKey: [client.workspace, actor.id, path],
    queryFn: () => client.onboarding(bot.id),
    refetchInterval: step ? 5000 : 15000,
  })
  const reload = () => void query.refetch()
  const action = useAction()
  const data = query.data
  if (!data) return query.error ? <Notice error={query.error} retry={reload} /> : <p>{t('加载中…', 'Loading…')}</p>
  const ready = data.agents.filter((a) => a.ready).length
  function start(draft: Draft | null) {
    void action.run(async () => {
      const current = await query.refetch({ throwOnError: true })
      if (!current.data) return
      const initial = firstStep(current.data, draft && current.data.draft)
      await client.v2('PUT', path + '/draft', initial, idempotencyKey())
      setStep(initial)
      if (initial.step !== 1) {
        const runner = current.data.devices.find((d) => d.id === initial.runnerId)
        if (runner && !runner.scanRequested)
          await client.v2('PATCH', `/devices/${runner.id}`, { action: 'scan' }, idempotencyKey())
      }
      reload()
    })
  }
  const add = (
    <button
      className="w-btn primary"
      type="button"
      disabled={action.busy}
      data-testid="agent-add"
      onClick={() => start(null)}
    >
      <Plus size={16} />
      {t('添加 Agent', 'Add Agent')}
    </button>
  )
  return (
    <section className="w-stack r-page" data-testid="agent-list">
      <div className="w-row wrap">
        <h3 className="w-grow">
          Agent · {data.agents.length}{' '}
          <span className="r-count">
            {ready} {t('可用', 'available')} · {data.agents.length - ready} {t('待处理', 'need attention')}
          </span>
        </h3>
        <button type="button" className="w-btn flat" onClick={reload}>
          <RefreshCw size={14} />
          {t('刷新', 'Refresh')}
        </button>
        {!!data.agents.length && add}
      </div>
      <Notice error={query.error || action.error} retry={reload} />
      {data.draft && (
        <div className="w-row wrap r-note">
          <span className="w-grow">
            {t('未完成的接入 · 保留 7 天', 'Unfinished setup · kept for 7 days')} {data.draft.name}
          </span>
          <button
            className="w-btn"
            data-testid="agent-resume-draft"
            type="button"
            disabled={action.busy}
            onClick={() => start(data.draft)}
          >
            {t('继续草稿', 'Resume draft')}
          </button>
        </div>
      )}
      {data.requests
        .filter((r) => r.status !== 'used')
        .map((r) => (
          <p key={r.id} className="r-note">
            {r.name} ·{' '}
            {Date.parse(r.expiresAt) <= Date.now()
              ? t('已过期，请重新申请', 'Expired, request again')
              : r.status === 'approved'
                ? t('已获批，请重新确认', 'Approved, confirm again')
                : r.status === 'denied'
                  ? t('申请被拒绝', 'Denied')
                  : t('等待授权', 'Awaiting approval')}{' '}
            · {time(r.expiresAt)}
          </p>
        ))}
      {!data.agents.length && (
        <div className="r-empty w-stack">
          <span className="r-symbol">
            <Cpu size={24} />
          </span>
          <h3>{t('让 Bot 使用你的本机工具', 'Give this Bot a local tool')}</h3>
          <p>
            {t(
              '复用已有 Runner 或连接新设备。授权后，Bot 可以聊天、处理工作项，也可以在隔离环境中编写代码。',
              'Reuse a Runner or connect a new device. Once authorized, the Bot can chat, work on issues and write code in isolation.',
            )}
          </p>
          {add}
        </div>
      )}
      {data.agents.map((agent) => (
        <AgentRow
          key={agent.agentId}
          {...{ agent, props, reload, d: data.devices.find((d) => d.id === agent.runnerId) }}
        />
      ))}
      {data.links.length > 0 && (
        <details className="r-card">
          <summary>
            {t('已关联的 Runner', 'Linked Runners')} · {data.links.length}
          </summary>
          <div className="w-stack r-body">
            {data.links.map((link) => {
              const d = data.devices.find((d) => d.id === link.runnerId)
              const agents = data.agents.filter((a) => a.runnerId === link.runnerId)
              return (
                <div className="w-stack" key={link.runnerId}>
                  {d && <RunnerLabel d={d} />}
                  <small>
                    {t('仅影响此 Bot', 'Only affects this Bot')} · {agents.length} Agent
                  </small>
                  <Lifecycle
                    scope="link"
                    target={link}
                    runs={agents.reduce((total, a) => total + a.activeRuns, 0)}
                    busy={action.busy}
                    save={(body) =>
                      void action.run(async () => {
                        await client.v2('PATCH', `/bots/${bot.id}/runners/${link.runnerId}`, body, idempotencyKey())
                        reload()
                      })
                    }
                  />
                </div>
              )
            })}
          </div>
        </details>
      )}
      {step && (
        <Wizard
          {...props}
          {...{ data, reload, initial: step }}
          close={() => {
            setStep(undefined)
            reload()
          }}
        />
      )}
    </section>
  )
}
function AgentRow({
  agent,
  d,
  props,
  reload,
}: {
  agent: Agent
  d: Runner | undefined
  props: BotPanelProps
  reload: () => void
}) {
  const { t, client, bot, project, go } = props
  const [expanded, setExpanded] = useState(false)
  const action = useAction()
  const save = (body: object) =>
    void action.run(async () => {
      await client.v2('PATCH', `/bots/${bot.id}/onboarding/${agent.agentId}`, body, idempotencyKey())
      reload()
    })
  const profile = d?.report?.profiles?.find((p) => p.key === agent.profile)
  return (
    <article className="r-card" data-testid={`agent-row-${agent.agentId}`}>
      <button
        type="button"
        className="r-summary"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        data-testid="agent-details"
      >
        <span className="r-identity">
          <span className="r-symbol">
            <Cpu size={18} />
          </span>
          <span>
            <strong>{agent.name}</strong>{' '}
            {agent.isDefault && (
              <span className="r-tag">
                <Star size={12} />
                {t('默认', 'Default')}
              </span>
            )}
            <small>
              {d?.name ?? 'Runner'} · {agent.engine} ·{' '}
              {agent.policy === 'follow' ? t('跟随设备', 'Follow device') : agent.model}
            </small>
          </span>
        </span>
        <span className="r-status" data-ready={agent.ready}>
          {agent.ready ? t('可用', 'Ready') : agent.paused ? t('已暂停', 'Paused') : t('待处理', 'Needs attention')}
          <small>
            {agent.activeRuns} {t('执行中', 'running')}
          </small>
        </span>
        <ChevronDown size={16} />
      </button>
      {expanded && (
        <div className="r-body w-stack">
          <Repair agent={agent} />
          <Capabilities agent={agent} />
          {agent.dailyExceeded && (
            <p className="r-note">
              {t(
                '今日后台额度已用完，UTC 午夜重置。仍可主动聊天或手动执行。',
                'Background limit reached. Resets at midnight UTC. Chat and manual runs remain available.',
              )}
            </p>
          )}
          <div className="w-row wrap">
            <span className="w-grow">
              {profile && (
                <>
                  {profile.name} ·{' '}
                  {profile.auth === 'local' ? t('本机登录', 'Local sign-in') : t('本机密钥', 'Local API key')} ·{' '}
                </>
              )}
              {agent.model === 'local' ? t('本机默认模型', 'Device default model') : agent.model} ·{' '}
              {agent.mode === 'scratch' ? t('隔离临时目录', 'Scratch folder') : agent.mode} {agent.repository} ·{' '}
              {agent.background
                ? `${agent.dailyRuns ?? '—'} ${t('次/天', 'runs/day')}`
                : t('未启用后台调用', 'No background access')}
            </span>
            <button
              className="w-btn"
              type="button"
              data-testid="agent-default"
              disabled={action.busy}
              onClick={() => save({ action: agent.isDefault ? 'unset' : 'default' })}
            >
              {agent.isDefault ? t('取消默认', 'Unset default') : t('设为默认', 'Set default')}
            </button>
          </div>
          <form
            className="w-row wrap"
            onSubmit={(e) => {
              e.preventDefault()
              save({ action: 'rename', name: new FormData(e.currentTarget).get('name') })
            }}
          >
            <input
              key={agent.name}
              required
              maxLength={100}
              name="name"
              aria-label={t('名称', 'Name')}
              defaultValue={agent.name}
            />
            <button className="w-btn" type="submit" disabled={action.busy}>
              {t('重命名', 'Rename')}
            </button>
            <button type="button" className="w-btn" onClick={() => go({ botTab: 'delivery' })}>
              {t('执行与交付', 'Runs & delivery')}
            </button>
          </form>
          {props.admin && !agent.manual && agent.ready && !agent.capabilities.work && (
            <div className="r-note" data-testid="agent-work-setup">
              {!agent.projectId ? (
                d?.owned && project ? (
                  t(
                    `处理 ${project.key} 工作项前，请在「工作环境与仓库」保存工作环境。非代码任务可选隔离临时目录。`,
                    `Save an environment under Environment & repository for ${project.key}. Use scratch for non-code tasks.`,
                  )
                ) : (
                  t(
                    '请选择项目，并请设备所有者配置工作环境。',
                    'Select a project and ask the device owner to map an environment.',
                  )
                )
              ) : agent.mode === 'scratch' && d?.owned ? (
                <>
                  {t(
                    '请等待 Runner 同步项目，核对 Agent 和项目后，在设备上授权并刷新。',
                    'Wait for Runner sync, verify the Agent and project, then approve locally and refresh.',
                  )}
                  <div>
                    <code style={{ overflowWrap: 'anywhere' }}>koi-runner approve --project {agent.projectId}</code>
                  </div>
                </>
              ) : (
                t(
                  '请设备所有者核对项目和本机授权。',
                  'Ask the device owner to verify project access and local approval.',
                )
              )}
            </div>
          )}
          {d?.owned && props.admin && !agent.manual && profile && project && (
            <details className="r-card">
              <summary>{t('工作环境与仓库', 'Environment & repository')}</summary>
              <form
                className="w-stack r-body"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (
                    !agent.projectId ||
                    confirm(
                      t(
                        '这将替换现有项目授权并重新申请设备确认。继续？',
                        'Replace the existing project grant and request device confirmation again?',
                      ),
                    )
                  )
                    save({ action: 'map', ...mapping(new FormData(e.currentTarget), project), projectId: project.id })
                }}
              >
                <strong>{project.name}</strong>
                <Environment
                  d={d}
                  initialMode={agent.mode}
                  project={project}
                  repository={agent.projectId === project?.id ? agent.repository : null}
                />
                <button type="submit" className="w-btn" data-testid="agent-map" disabled={action.busy}>
                  {t('保存工作环境', 'Save environment')}
                </button>
              </form>
            </details>
          )}
          {props.admin && !agent.manual && agent.capabilities.work && (
            <form
              className="w-row wrap"
              onSubmit={(e) => {
                e.preventDefault()
                const ref = String(new FormData(e.currentTarget).get('issue')).trim()
                void action.run(async () => {
                  const issue = await client.get<Issue>(`/issues/${encodeURIComponent(ref)}`)
                  if (issue.assigneeId !== bot.id)
                    throw Error(t('请先将工作项指派给此 Bot。', 'Assign the issue to this Bot first.'))
                  if (!issue.ready)
                    throw Error(t('工作项未就绪，请检查状态和阻塞项。', 'Check the issue status and blockers.'))
                  if (issue.projectId !== agent.projectId)
                    throw Error(
                      t('工作项不属于此 Agent 已授权的项目。', 'This issue is outside the authorized project.'),
                    )
                  const acceptPending = issue.assignment === 'pending'
                  const { selected } = await client.get<{ selected: { bindingId: string } | null }>(
                    `/bots/${bot.id}/route?ref=${issue.id}&mode=Required&agentId=${agent.agentId}`,
                  )
                  if (!selected)
                    throw Error(
                      t(
                        '此 Agent 当前无法执行，请检查路由预览。',
                        'This Agent cannot run the issue. Check the route preview.',
                      ),
                    )
                  if (
                    !confirm(
                      (acceptPending
                        ? t(
                            '允许 Bot 在设备领取时接受指派并执行一次？可能产生费用。',
                            'Let the Bot accept the assignment on pickup and run once? Charges may apply.',
                          )
                        : t('仅授权本次执行，可能产生费用。继续？', 'Authorize one run? Charges may apply.')) +
                        ` ${issue.key} · ${agent.name}`,
                    )
                  )
                    return
                  await client.v2(
                    'POST',
                    `/issues/${issue.id}/dispatch`,
                    {
                      manual: true,
                      ...(acceptPending && { acceptPending }),
                      bindingId: selected.bindingId,
                      version: issue.version,
                    },
                    idempotencyKey(),
                  )
                  props.notify(t('已授权一次执行，等待设备领取', 'One run authorized. Waiting for Runner.'))
                  reload()
                })
              }}
            >
              <input
                required
                name="issue"
                aria-label={t('工作项编号', 'Issue key')}
                placeholder={t('已指派的工作项编号', 'Assigned issue key')}
              />
              <button type="submit" data-testid="agent-dispatch" disabled={action.busy} className="w-btn">
                {t('手动执行一次', 'Run once')}
              </button>
            </form>
          )}
          <Diagnostics {...{ agent, d, props }} />
          <Lifecycle scope="agent" target={agent} runs={agent.activeRuns} busy={action.busy} save={save} />
          <Notice error={action.error} retry={reload} />
        </div>
      )}
    </article>
  )
}
