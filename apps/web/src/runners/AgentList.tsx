import type { Overview } from '../../../../packages/operations/activity.ts'
import type { Page, Project } from '../../../../packages/sdk/index.ts'
import type { Issue } from '../../../../packages/contracts/index.ts'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, Cpu, Plus, RefreshCw, Star } from 'lucide-react'
import { useState } from 'react'
import type { BotPanelProps } from '../bots/panel.ts'
import { idempotencyKey } from '../idempotency.ts'
import { Notice, useAction, useGet } from '../ui.tsx'
import { Lifecycle, RunnerLabel, time } from './controls.tsx'
import { Capabilities, Diagnostics, Repair, WorkStatus } from './diagnostics.tsx'
import { canMap, Environment, ScopeSummary } from './Environment.tsx'
import { allowsProject, initialChoice, mapping, projectScopeOf } from './scope.ts'
import { type Agent, type Draft, type GrantRequest, firstStep, type Runner, type Step } from './model.ts'
import Wizard from './Wizard.tsx'

export default function AgentList(props: BotPanelProps & { advanced: () => void }) {
  const { bot, actor, client, t } = props
  const path = `/bots/${bot.id}/onboarding`
  const [wizard, setWizard] = useState<{ initial: Step; request: GrantRequest | undefined }>()
  const list = useGet<Page<Project>>(client, '/projects')
  const projects = list.data?.items ?? (props.project ? [props.project] : [])
  const query = useQuery({
    queryKey: [client.workspace, actor.id, path],
    queryFn: () => client.onboarding(bot.id),
    refetchInterval: wizard ? 5000 : 15000,
  })
  const activityPath = `/bots/${bot.id}/activity?projectId=${props.project?.id}`
  const showPolicy = !!props.project && props.canManage && bot.kind === 'ordinary' && bot.state === 'active'
  const activity = useQuery({
    queryKey: [client.workspace, activityPath],
    queryFn: () => client.v2<Overview>('GET', activityPath),
    enabled: showPolicy,
    refetchInterval: 15000,
  })
  const reload = () => {
    void query.refetch()
    if (showPolicy) void activity.refetch()
  }
  const action = useAction()
  const data = query.data
  if (!data) return query.error ? <Notice error={query.error} retry={reload} /> : <p>{t('加载中…', 'Loading…')}</p>
  const ready = data.agents.filter((a) => a.ready).length
  function start(draft: Draft | null, requestId?: string) {
    void action.run(async () => {
      const current = await query.refetch({ throwOnError: true })
      if (!current.data) return
      const active = current.data.requests.filter(
        (r) => (r.status === 'approved' || r.status === 'pending') && Date.parse(r.expiresAt) > Date.now(),
      )
      const target = active.find((r) => r.id === requestId)
      if (requestId && !target) throw Error(t('申请已失效，请刷新。', 'Request unavailable. Refresh and retry.'))
      const profile =
        target &&
        current.data.devices
          .find((d) => d.id === target.runnerId)
          ?.report?.profiles?.find((p) => p.key === target.profile)
      const initial = firstStep(
        current.data,
        target && profile
          ? {
              step: 3,
              runnerId: target.runnerId,
              profile: profile.key,
              fingerprint: profile.fingerprint,
              name: target.name,
            }
          : draft && current.data.draft,
      )
      if (target && (!profile || initial.step !== 3))
        throw Error(t('设备或账号不可用，请检查后重新申请。', 'Check the device and account before requesting again.'))
      const request =
        target ??
        (draft && initial.step === 3
          ? active.find((r) => r.runnerId === initial.runnerId && r.profile === initial.profile)
          : undefined)
      await client.v2('PUT', path + '/draft', initial, idempotencyKey())
      setWizard({ initial, request })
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
      {showPolicy && (
        <div data-testid="agent-assignment-policy">
          {props.project?.key} · {t('Bot 指派策略', 'Bot assignment policy')} ·{' '}
          {activity.isError || !activity.data
            ? t('待验证', 'Unverified')
            : activity.data.assignmentMode === 'execute'
              ? t('自动接单并执行', 'Accept and run automatically')
              : activity.data.assignmentMode === 'accept'
                ? t('自动接单', 'Accept automatically')
                : t('仅通知', 'Notify only')}
        </div>
      )}
      <Notice error={query.error || action.error} retry={reload} />
      <Notice error={list.error} retry={() => void list.refetch()} />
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
          <div key={r.id} className="r-note">
            {r.name} ·{' '}
            {Date.parse(r.expiresAt) <= Date.now()
              ? t('已过期，请重新申请', 'Expired, request again')
              : r.status === 'approved'
                ? t('已获批，请重新确认', 'Approved, confirm again')
                : r.status === 'denied'
                  ? t('申请被拒绝', 'Denied')
                  : t('等待授权', 'Awaiting approval')}{' '}
            · {time(r.expiresAt)}
            <ScopeSummary source={r.scope} projects={projects} testId="agent-request-scope" />
            {r.status === 'approved' && Date.parse(r.expiresAt) > Date.now() && (
              <button
                type="button"
                className="w-btn"
                disabled={action.busy}
                data-testid={`agent-resume-request-${r.id}`}
                onClick={() => start(null, r.id)}
              >
                {t('核对并接入', 'Review and connect')}
              </button>
            )}
          </div>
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
          {...{ agent, props, projects, reload, d: data.devices.find((d) => d.id === agent.runnerId) }}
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
      {wizard && (
        <Wizard
          {...props}
          {...wizard}
          {...{ data, reload, projects }}
          close={() => {
            setWizard(undefined)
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
  projects,
  reload,
}: {
  agent: Agent
  d: Runner | undefined
  props: BotPanelProps
  projects: Project[]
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
  const pendingProjects = agent.bindings?.some((b) => !b.approved)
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
        <span className="r-status" data-ready={agent.ready && !pendingProjects}>
          {agent.ready
            ? pendingProjects
              ? t('项目待本机批准', 'Project approval pending')
              : t('可用', 'Ready')
            : agent.paused
              ? t('已暂停', 'Paused')
              : t('待处理', 'Needs attention')}
          <small>
            {agent.activeRuns} {t('执行中', 'running')}
          </small>
        </span>
        <ChevronDown size={16} />
      </button>
      {expanded && (
        <div className="r-body w-stack">
          <Repair agent={agent} />
          {!agent.manual && <WorkStatus agent={agent} projects={projects} />}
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
              {agent.model === 'local' ? t('本机默认模型', 'Device default model') : agent.model}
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
          {d?.owned && props.admin && !agent.manual && !agent.background && projectScopeOf(agent).type !== 'none' && (
            <form
              className="w-row wrap"
              onSubmit={(e) => {
                e.preventDefault()
                const dailyRuns = Number(new FormData(e.currentTarget).get('dailyRuns'))
                if (
                  confirm(
                    t(
                      `为所有已授权项目开启后台执行（空间授权包含未来项目），平台每天最多 ${dailyRuns} 次。任务可能立即执行并产生费用。请在 Runner Desktop 重新批准并核对本机额度。继续？`,
                      `Enable background runs for all authorized projects, including future projects for workspace grants? The platform limit is ${dailyRuns} runs per day. Tasks may run immediately and incur costs. You must approve again and check the local quota in Runner Desktop.`,
                    ),
                  )
                )
                  save({ action: 'enableBackground', version: agent.version, dailyRuns, consent: true })
              }}
            >
              <label>
                {t('平台每日后台执行上限', 'Daily platform background run limit')}
                <input type="number" name="dailyRuns" required min={1} max={100000} defaultValue={20} />
              </label>
              <button type="submit" className="w-btn" data-testid="agent-enable-background" disabled={action.busy}>
                {t('开启后台执行', 'Enable background runs')}
              </button>
            </form>
          )}
          {d?.owned && props.admin && !agent.manual && profile && (
            <details className="r-card">
              <summary>{t('工作环境与仓库', 'Environment & repository')}</summary>
              <Editor
                key={JSON.stringify([agent.version, agent.projectScope, agent.projectId, agent.mode, agent.repository])}
                {...{ d, agent, projects, project, workspace: client.workspace, save, busy: action.busy, t }}
              />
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
                  if (!allowsProject(agent, issue.projectId, client.workspace))
                    throw Error(
                      t(
                        '此 Agent 未获准处理该项目，请检查项目范围和本机授权。',
                        'Check this Agent’s project scope and local approval for this issue.',
                      ),
                    )
                  const acceptPending = issue.assignment === 'pending'
                  const { selected } = await client.get<{ selected: { bindingId: string } | null }>(
                    `/bots/${bot.id}/route?ref=${issue.id}&mode=Required&agentId=${agent.agentId}`,
                  )
                  if (!selected || !allowsProject(agent, issue.projectId, client.workspace, selected.bindingId))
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
          <Diagnostics {...{ agent, d, props, reload }} />
          <Lifecycle scope="agent" target={agent} runs={agent.activeRuns} busy={action.busy} save={save} />
          <Notice error={action.error} retry={reload} />
        </div>
      )}
    </article>
  )
}

function Editor({
  agent,
  d,
  project,
  projects,
  workspace,
  t,
  save,
  busy,
}: Pick<BotPanelProps, 'project' | 't'> & {
  agent: Agent
  d: Runner
  projects: Project[]
  workspace: string | undefined
  save: (body: object) => void
  busy: boolean
}) {
  const [choice, change] = useState(() => initialChoice(project, agent))
  const options = { d, project, projects, workspace, choice }
  const valid = canMap(options)
  const body = mapping(choice)
  return (
    <form
      className="w-stack r-body"
      onSubmit={(e) => {
        e.preventDefault()
        if (!valid) return
        if (
          projectScopeOf(agent).type !== 'none' &&
          !confirm(
            t(
              '这将替换现有项目授权并重新申请设备确认。继续？',
              'Replace the existing project grant and request device confirmation again?',
            ),
          )
        )
          return
        save({ action: 'map', ...body })
      }}
    >
      <Environment {...options} change={change} />
      <ScopeSummary
        source={{ ...body, background: agent.background, ...(agent.dailyRuns && { dailyRuns: agent.dailyRuns }) }}
        projects={projects}
      />
      <small>{t('保存不会更改后台调用授权。', 'Saving does not change background access.')}</small>
      <button type="submit" className="w-btn" data-testid="agent-map" disabled={busy || !valid}>
        {t('保存工作环境', 'Save environment')}
      </button>
    </form>
  )
}
