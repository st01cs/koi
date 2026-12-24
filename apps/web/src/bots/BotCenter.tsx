import {
  Archive,
  ArrowLeft,
  Bot as BotIcon,
  ChevronRight,
  MessagesSquare,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  Stethoscope,
} from 'lucide-react'
import { useState } from 'react'
import type { Bot, Page } from '../../../../packages/sdk/index.ts'
import { idempotencyKey } from '../idempotency.ts'
import { Notice, type Scope, tone, useGet, useText } from '../ui.tsx'
import { BotForm } from './BotForm.tsx'
import { roles, states, templates, useIdentityAction } from './identity.ts'
import type { BotPanel, BotPanelProps } from './panel.ts'
import './bots.css'

const overview: BotPanel = { id: 'overview', order: 1, label: ['概览', 'Overview'], Component: Overview }
const extensions = import.meta.glob<BotPanel>('./panels/*.tsx', { eager: true, import: 'default' })
const panels = [overview, ...Object.values(extensions)].sort((a, b) => a.order - b.order)

type Props = Omit<BotPanelProps, 'bot' | 'admin' | 'canManage' | 't'> & Pick<Scope, 'go' | 'loc' | 'create'>

export default function BotCenter(props: Props) {
  const { client, actor, loc, go, notify } = props
  const t = useText()
  const admin = actor.type === 'human' && ['owner', 'admin'].includes(actor.role)
  const directory = useGet<Page<Bot>>(client, '/bots')
  const profile = useGet<Bot>(client, loc.bot ? `/bots/${loc.bot}` : '')
  const [dialog, setDialog] = useState<'new' | Bot | null>(admin && !loc.bot && loc.botTab === 'new' ? 'new' : null)
  const [cards, setCards] = useState(false)
  const [search, setSearch] = useState('')
  const [state, setState] = useState('')
  const items = directory.data?.items.filter((b) => b.kind === 'ordinary') ?? []
  const filtered = items.filter(
    (b) =>
      (!state || b.state === state) &&
      `${b.name} @${b.username} ${b.description}`.toLowerCase().includes(search.trim().toLowerCase()),
  )
  const selected = profile.data?.kind === 'ordinary' ? profile.data : undefined
  const query = loc.bot ? profile : directory
  const show = (bot: string) => go({ bot, botTab: '', issue: '', view: 'bots', space: client.workspace ?? '' })
  return (
    <section className="b-center" data-testid="bot-center">
      <div className="b-wrap w-stack">
        {loc.bot ? (
          <button type="button" className="w-btn flat b-back" data-testid="bot-back" onClick={() => show('')}>
            <ArrowLeft size={15} />
            {t('全部 Bot', 'All Bots')}
          </button>
        ) : (
          <div className="w-row wrap">
            <h1>{t('Bot 中心', 'Bot Center')}</h1>
            <span className="w-grow" />
            <button type="button" className="w-btn" data-testid="bot-layout" onClick={() => setCards(!cards)}>
              {cards ? t('表格视图', 'Table view') : t('卡片视图', 'Card view')}
            </button>
            {admin && (
              <button type="button" className="w-btn primary" data-testid="bot-new" onClick={() => setDialog('new')}>
                <Plus size={16} />
                {t('新建 Bot', 'New Bot')}
              </button>
            )}
          </div>
        )}
        <Notice error={query.error} retry={query.refetch} />
        {query.isLoading && (
          <div role="status" className="w-empty">
            {t('加载中…', 'Loading…')}
          </div>
        )}
        {!query.error && !loc.bot && directory.data && (
          <>
            <div className="w-row b-tools">
              <label className="b-search w-grow">
                <Search size={16} />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  data-testid="bot-search"
                  placeholder={t('搜索名称、用户名或职责', 'Search by name, username or description')}
                  aria-label={t('搜索 Bot', 'Search Bots')}
                />
              </label>
              <select
                data-testid="bot-filter"
                aria-label={t('状态', 'Status')}
                value={state}
                onChange={(e) => setState(e.target.value)}
              >
                <option value="">{t('全部状态', 'All states')}</option>
                {Object.entries(states).map(([id, label]) => (
                  <option key={id} value={id}>
                    {t(...label)}
                  </option>
                ))}
              </select>
            </div>
            <div
              className={cards ? 'b-cards' : 'b-list'}
              data-testid="bot-list"
              data-layout={cards ? 'cards' : 'table'}
            >
              <div className="b-row b-columns">
                <span>Bot · {filtered.length}</span>
                <span className="b-summary">{t('职责', 'Responsibilities')}</span>
                <span>{t('状态', 'Status')}</span>
              </div>
              {filtered.map((bot) => (
                <button
                  key={bot.id}
                  type="button"
                  className="b-row"
                  data-testid={`bot-row-${bot.id}`}
                  onClick={() => show(bot.id)}
                >
                  <span className="w-row">
                    <Mark bot={bot} />
                    <span className="b-name">
                      <strong className="w-trunc">{bot.name}</strong>
                      <span className="w-trunc">@{bot.username}</span>
                    </span>
                  </span>
                  <span className="w-trunc b-summary">{bot.description || '·'}</span>
                  <State bot={bot} />
                  <ChevronRight size={15} />
                </button>
              ))}
              {!filtered.length && <p className="w-empty">{t('没有符合条件的 Bot', 'No matching Bots')}</p>}
            </div>
          </>
        )}
        {loc.bot && !profile.error && selected && (
          <Profile key={selected.id} {...props} bot={selected} admin={admin} edit={() => setDialog(selected)} />
        )}
        {dialog && (
          <BotForm
            {...props}
            admin={admin}
            {...(dialog === 'new' ? { sources: items } : { bot: dialog })}
            close={() => {
              setDialog(null)
              if (loc.botTab === 'new') go({ botTab: '' }, true)
            }}
            saved={(bot) => {
              setDialog(null)
              if (dialog === 'new') show(bot.id)
              notify(t('已保存 Bot', 'Bot saved'))
            }}
          />
        )}
      </div>
    </section>
  )
}

function Mark({ bot }: { bot: Bot }) {
  return (
    <span className={`b-mark ${tone(bot.username)}`}>
      <BotIcon size="60%" />
    </span>
  )
}
function State({ bot }: { bot: Bot }) {
  const t = useText()
  return (
    <span className="b-status" data-testid="bot-status" data-state={bot.state}>
      {t(...states[bot.state])}
    </span>
  )
}

const enable = ['enable', 'active', Play, ['启用', 'Enable']] as const
const transitions = {
  draft: enable,
  suspended: enable,
  active: ['disable', 'suspended', Pause, ['暂停', 'Suspend']],
  archived: ['restore', 'suspended', RotateCcw, ['恢复为暂停', 'Restore as suspended']],
} as const

function Profile(props: Props & { bot: Bot; admin: boolean; edit: () => void }) {
  const { actor, bot, admin, client, refresh, edit, project, create, loc, go } = props
  const t = useText()
  const action = useIdentityAction()
  const [control, next, Icon, text] = transitions[bot.state]
  const canManage = actor.type === 'human' && (admin || bot.maintainerIds.includes(actor.id))
  const current = panels.find((p) => p.id === loc.botTab) ?? overview
  function transition(state: Bot['state']) {
    if (
      state === 'archived' &&
      !confirm(
        t(`归档 ${bot.name}？归档后无法指派新工作。`, `Archive ${bot.name}? It will no longer accept new assignments.`),
      )
    )
      return
    void action.run(async () => {
      try {
        await client.patch(`/bots/${bot.id}`, { version: bot.version, state }, idempotencyKey())
      } finally {
        refresh()
      }
    })
  }
  return (
    <div className="w-stack" data-testid="bot-profile">
      <div className="w-row wrap b-header">
        <Mark bot={bot} />
        <div className="w-grow">
          <h1>{bot.name}</h1>
          <div className="w-row wrap">
            <span className="w-small">@{bot.username}</span>
            <State bot={bot} />
          </div>
        </div>
        <div className="w-row wrap">
          {bot.state === 'active' && (
            <button type="button" className="w-btn" data-testid="bot-message" onClick={() => go({ botTab: 'chat' })}>
              <MessagesSquare size={15} />
              {t('发消息', 'Message')}
            </button>
          )}
          {canManage && bot.state !== 'archived' && (
            <button
              type="button"
              className="w-btn"
              data-testid="bot-diagnostics"
              onClick={() => go({ botTab: 'routing' })}
            >
              <Stethoscope size={15} />
              {t('诊断', 'Diagnostics')}
            </button>
          )}
          {canManage && bot.state !== 'archived' && (
            <button type="button" className="w-btn" data-testid="bot-edit" disabled={action.busy} onClick={edit}>
              <Pencil size={14} />
              {t('编辑', 'Edit')}
            </button>
          )}
          {admin && (
            <button
              type="button"
              className={next === 'active' ? 'w-btn primary' : 'w-btn'}
              data-testid={`bot-${control}`}
              disabled={action.busy}
              onClick={() => transition(next)}
            >
              <Icon size={14} />
              {t(text[0], text[1])}
            </button>
          )}
          {project &&
            bot.state === 'active' &&
            bot.role === 'member' &&
            props.actors.some((a) => a.id === bot.id && a.status === 'active') &&
            actor.role !== 'viewer' && (
              <button
                type="button"
                className="w-btn primary"
                data-testid="bot-assign"
                onClick={() => create({ assigneeId: bot.id })}
              >
                <Plus size={15} />
                {t('指派工作', 'Assign issue')}
              </button>
            )}
        </div>
      </div>
      <Notice error={action.error} />
      {canManage && bot.state !== 'archived' && current === overview && <Readiness {...props} />}
      <div className="b-tabs">
        {panels.map((p) => (
          <button
            key={p.id}
            type="button"
            data-testid={`bot-tab-${p.id}`}
            aria-pressed={p.id === current.id}
            onClick={() => go({ botTab: p.id })}
          >
            {t(...p.label)}
          </button>
        ))}
      </div>
      <div key={current.id} data-testid={`bot-panel-${current.id}`}>
        <current.Component {...props} canManage={canManage} t={t} />
      </div>
      {admin && current === overview && bot.state !== 'archived' && (
        <button
          type="button"
          className="w-btn flat b-archive"
          data-testid="bot-archive"
          disabled={action.busy}
          onClick={() => transition('archived')}
        >
          <Archive size={14} />
          {t('归档 Bot', 'Archive Bot')}
        </button>
      )}
    </div>
  )
}

function Overview({ bot, actors, t }: BotPanelProps) {
  const template = templates.find(([id]) => id === bot.template)
  const role = Object.entries(roles).find(([key]) => key === bot.role)?.[1]
  return (
    <div className="b-overview">
      <div className="w-stack">
        <h3>{t('职责', 'Responsibilities')}</h3>
        <p>{bot.description || t('尚未填写职责。', 'No description yet.')}</p>
        <div className="b-note">
          {t(
            '启用与执行是分开的。没有执行配置的 Bot 可以接受指派，但无法自动开工。',
            'Enabling a Bot does not start a run. A Bot without an execution configuration can receive work but cannot start automatically.',
          )}
        </div>
      </div>
      <dl>
        <dt>{t('空间角色', 'Workspace role')}</dt>
        <dd>{role ? t(...role) : bot.role}</dd>
        <dt>{t('维护者', 'Maintainers')}</dt>
        <dd>
          {bot.maintainerIds.map((id) => actors.find((a) => a.id === id)?.name ?? id.slice(0, 8)).join(', ') || '·'}
        </dd>
        <dt>{t('模板', 'Template')}</dt>
        <dd>{template ? t(template[1], template[2]) : bot.template}</dd>
        <dt>{t('版本', 'Version')}</dt>
        <dd>{bot.version}</dd>
      </dl>
    </div>
  )
}

function Readiness({ client, project, bot, go }: Props & { bot: Bot }) {
  const t = useText()
  const params = new URLSearchParams({ mode: 'Auto' })
  if (project) params.set('projectId', project.id)
  const preview = useGet<{ items: { reason: string | null }[]; selected: { name: string } | null }>(
    client,
    `/bots/${bot.id}/route?${params}`,
  )
  const fixes: Record<string, string> = {
    AGENT_DISABLED: t('启用 Agent。', 'Enable an Agent.'),
    CONNECTION_UNAVAILABLE: t('检查模型连接。', 'Check the model connection.'),
    NO_BINDING: t('检查 Agent 的工作环境与项目授权。', 'Check the Agent environment and project access.'),
    BINDING_UNAVAILABLE: t('核对项目和绑定范围。', 'Check the project and binding scope.'),
    DEVICE_OFFLINE: t('重新连接 Runner。', 'Reconnect the Runner.'),
    DEVICE_REFUSED: t('请在设备上核准绑定。', 'Approve the binding on the device.'),
    ISOLATION_REQUIRED: t('检查设备隔离与信任等级。', 'Check device isolation and trust.'),
    ENVIRONMENT_MISMATCH: t('核对引擎、模式和工具。', 'Check engine, mode and tools.'),
    BUDGET_EXHAUSTED: t('核对每日预算。', 'Review the daily budget.'),
    AT_CAPACITY: t('等待空闲槽位。', 'Wait for a free slot.'),
    BOT_UNAVAILABLE: t('请先检查 Bot 状态。', 'Check the Bot state.'),
    NO_CONFIGURATION: t('添加执行配置。', 'Add an execution configuration.'),
  }
  const result = preview.error ? undefined : preview.data
  const reasons = new Set(result?.items.map((item) => item.reason))
  if (result && !result.items.length) reasons.add('NO_CONFIGURATION')
  return (
    <section className="b-note w-stack" data-testid="bot-readiness">
      <div className="w-row wrap">
        <strong className="w-grow">
          {t('自动路由预览', 'Automatic route preview')} · {project?.key ?? bot.name}
        </strong>
        <button
          type="button"
          className="w-btn"
          data-testid="bot-recheck"
          disabled={preview.isFetching}
          onClick={() => preview.refetch()}
        >
          {t('重新检查', 'Recheck')}
        </button>
      </div>
      <Notice error={preview.error} retry={preview.refetch} />
      {preview.isPending && <span role="status">…</span>}
      {result && (
        <p>
          {result.selected
            ? `${t('推荐', 'Suggested')} · ${result.selected.name}`
            : t('暂无可用配置', 'No eligible route')}{' '}
          · {t('未启动执行或调用模型。', 'No run or model call started.')}
        </p>
      )}
      {!result?.selected &&
        [...reasons].map(
          (reason) =>
            reason && (
              <p key={reason}>
                {reason} · {fixes[reason] ?? t('核对执行接入。', 'Check routing.')}
              </p>
            ),
        )}
      <div className="w-row wrap">
        <button className="w-btn" type="button" onClick={() => go({ botTab: 'home' })}>
          {t('检查文件', 'Inspect files')}
        </button>
        <button className="w-btn" type="button" onClick={() => go({ botTab: 'routing' })}>
          {t('添加 Agent 或检查环境', 'Add Agent or check environment')}
        </button>
      </div>
    </section>
  )
}
