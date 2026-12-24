import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { type AutomationAction, type AutomationSettings, automationAction } from '../../../../packages/sdk/index.ts'
import { issueTypes, priorities } from '../model.ts'
import {
  ActorOptions,
  Badge,
  fields,
  IssueLink,
  IssueSelect,
  ReasonButton,
  Results,
  Tabs,
  text,
  useOps,
  useRows,
} from './shared.tsx'

type Toggleable = { id: string; projectId: string; enabled: boolean }
type Rule = Toggleable & {
  archived?: boolean
  name: string
  trigger: string
  action: AutomationAction
  value: string | null
  targetId: string | null
  version: number
  condition: Record<string, string>
}
type Hook = Toggleable & { name: string; direction: string; url: string | null; events: string[] }
type Repo = Toggleable & { repository: string; tokenEnv: string }
type Snapshot = {
  id: string
  issueId: string
  pr: number | null
  branch: string | null
  sha: string
  state: string
  checks: { name: string; status: string; conclusion: string | null }[]
}
type Attempt = {
  id: string
  status: string
  attempts: number
  createdAt: string
  error: string | null
  eventId: string
}
type RuleAttempt = Attempt & {
  ruleId: string
  ruleName?: string | null
  version: number
  issueId: string
  rootId: string
  initiatorId: string
  actorId: string | null
}
const triggers: Record<string, string> = {
  'issue.created': '创建工作项',
  'issue.assigned': '指派工作项',
  'issue.transitioned': '状态变更',
  'issue.updated': '更新工作项',
  'dependency.resolved': '依赖解除',
  'blocker.resolved': '阻塞解除',
  'decision.answered': '决策已答复',
  'children.completed': '子项全部完成',
  'record.submission': '提交交付',
  'review.completed': '完成评审',
  'run.lost': '执行失联',
}
const actions: Record<AutomationAction, [string, string]> = {
  notify: ['通知', 'Send notification'],
  wake: ['唤醒', 'Wake Bot'],
  assign: ['指派', 'Assign issue'],
  review: ['请求评审', 'Request review'],
  comment: ['添加评论', 'Add comment'],
  priority: ['修改优先级', 'Change priority'],
  transition: ['转换状态', 'Change status'],
  title: ['修改标题', 'Change title'],
}
function useAutomationAdmin() {
  const { admin, client, actor } = useOps()
  return admin && (client.version === 'v1' || (actor.type === 'human' && actor.status === 'active'))
}
export function Automation() {
  const { t, admin, client } = useOps()
  if (client.version === 'v2' || !admin) return <Rules />
  return (
    <Tabs
      tabs={{
        rules: { label: t('规则', 'Rules'), content: <Rules /> },
        webhooks: { label: 'Webhooks', content: <Webhooks /> },
        github: { label: 'GitHub', content: <GitHub /> },
      }}
    />
  )
}
function Toggle({ item, base, blocked = false }: { item: Toggleable; base: string; blocked?: boolean }) {
  const { save, t } = useOps()
  const admin = useAutomationAdmin()
  return (
    <>
      <Badge value={item.enabled ? 'enabled' : 'disabled'} />
      {admin && (
        <button
          type="button"
          disabled={blocked && !item.enabled}
          onClick={() => void save(`${base}/${item.id}`, { enabled: !item.enabled }, 'PATCH')}
        >
          {item.enabled ? t('禁用', 'Disable') : t('启用', 'Enable')}
        </button>
      )}
    </>
  )
}
function Permissions({ settings }: { settings: AutomationSettings }) {
  const { t, project, save } = useOps()
  const admin = useAutomationAdmin()
  const { bot, projectId, version, allowed, projectAccess } = settings
  return (
    <section className="o-card o-stack" data-testid="automation-permissions">
      <div className="o-row" data-testid="automation-actor">
        <h2>{bot.name}</h2>
        <span>@{bot.username}</span>
        <Badge value={bot.role} />
        <span>{t('平台管理的自动化 Bot', 'Platform-managed Automation Bot')}</span>
      </div>
      <p>
        {t(
          '规则由此 Bot 执行，不继承创建者或触发者的权限。只有人类空间管理员可以更改自动化设置。',
          'Rules run as this Bot without inheriting permissions from the creator or initiator. Only human workspace admins can change automation settings.',
        )}
      </p>
      <form
        className="o-stack"
        key={`${projectId}:${version}`}
        onSubmit={(e) => {
          const f = fields(e)
          if (admin)
            void save('/automation/permissions', {
              projectId,
              version,
              allowed: f.getAll('allowed'),
              reason: text(f, 'reason'),
            })
        }}
      >
        <fieldset disabled={!admin}>
          <legend>
            {project.key} · {t('允许的规则动作', 'Allowed rule actions')}
          </legend>
          <p>
            {t(
              '仅适用于本项目的规则。未勾选的动作将被拒绝，包括已启用规则中的动作。',
              'These permissions apply only to rules in this project. Unchecked actions are denied, even for enabled rules.',
            )}
          </p>
          {!projectAccess && (
            <p className="o-alert">
              {t(
                '此 Bot 无法访问本项目，所有规则动作均被拒绝。',
                'This Bot lacks project access. All rule actions are denied.',
              )}
            </p>
          )}
          <div className="o-rule-actions">
            {automationAction.options.map((action) => (
              <label key={action}>
                <input
                  type="checkbox"
                  data-testid={`permission-${action}`}
                  name="allowed"
                  value={action}
                  defaultChecked={allowed.includes(action)}
                />
                {t(...actions[action])}
              </label>
            ))}
          </div>
        </fieldset>
        {admin && (
          <div className="o-form">
            <label>
              {t('权限变更理由', 'Reason for permission change')}
              <input data-testid="permission-reason" name="reason" required pattern=".*\S.*" maxLength={512} />
            </label>
            <button type="submit" className="o-primary" data-testid="permission-save">
              {t('保存权限', 'Save permissions')}
            </button>
          </div>
        )}
      </form>
    </section>
  )
}
function Rules() {
  const { t, client, who, project, date, save } = useOps()
  const admin = useAutomationAdmin()
  const v2 = client.version === 'v2'
  const path = `/automation/settings?projectId=${project.id}`
  const settings = useQuery({ queryKey: [path], queryFn: () => client.get<AutomationSettings>(path), enabled: v2 })
  const bot = settings.data?.bot
  const allowed = !v2 ? automationAction.options : settings.data?.projectAccess ? settings.data.allowed : []
  const rules = useRows<Rule>('/automations')
  const [editing, edit] = useState<Rule>()
  const scoped = rules.items.filter((r) => r.projectId === project.id)
  const items = scoped.filter((r) => !r.archived)
  const archived = scoped.filter((r) => r.archived)
  const history = useRows<RuleAttempt>(
    v2 ? `/automations/history?projectId=${project.id}` : '/automations/history',
    true,
  )
  const controls = useRows<{ projectId: string | null; paused: boolean; reason: string }>('/automation/control', true)
  const workspacePaused = controls.items.some((c) => c.projectId === null && c.paused)
  const projectPaused = controls.items.some((c) => c.projectId === project.id && c.paused)
  const attempts = v2 ? history.items : history.items.filter((h) => items.some((i) => i.id === h.ruleId))
  function identity(id: string | null) {
    if (!id) return t('未记录', 'Not recorded')
    return id === bot?.id ? `${bot.name} @${bot.username}` : who(id)
  }
  return (
    <>
      {v2 && (
        <Results query={settings} empty={false}>
          {settings.data && <Permissions settings={settings.data} />}
        </Results>
      )}
      <Results query={controls} empty={false}>
        {v2 && (
          <div>
            <div className="o-row" data-testid="automation-effective">
              <h2>{t('当前项目自动化', 'Project automation')}</h2>
              <Badge value={workspacePaused || projectPaused ? 'paused' : 'active'} />
              {workspacePaused && t('工作空间暂停优先于项目设置', 'Workspace pause overrides project settings')}
            </div>
            <p>
              {t(
                '暂停同时影响规则和已有的计划活动。恢复后可能补处理暂停期间的事件。',
                'Pausing affects rules and existing scheduled activities. Unprocessed events may run when automation resumes.',
              )}
            </p>
          </div>
        )}
        <div className="o-grid">
          {[project.id, null].map((id) => {
            const current = controls.items.find((c) => c.projectId === id)
            const target = id ? project.name : t('整个工作空间', 'Entire workspace')
            return (
              <div key={id ?? 'all'} className="o-card">
                <div className="o-row">
                  <strong>{target}</strong>
                  {v2 && !current?.paused ? (
                    <Badge value="active" label={t('未暂停', 'Not paused')} />
                  ) : (
                    <Badge value={current?.paused ? 'paused' : 'active'} />
                  )}
                  <span className="o-grow" />
                  {admin && (
                    <ReasonButton
                      path="/automation/control"
                      target={target}
                      label={
                        current?.paused ? t('恢复自动化', 'Resume automation') : t('暂停自动化', 'Pause automation')
                      }
                      body={{ paused: !current?.paused, ...(id && { projectId: id }) }}
                    />
                  )}
                </div>
                {current?.reason && <p>{current.reason}</p>}
              </div>
            )
          })}
        </div>
      </Results>
      {admin && (
        <RuleForm key={editing?.id ?? 'create'} allowed={allowed} editing={editing} close={() => edit(undefined)} />
      )}
      <h2>{t('项目规则', 'Project rules')}</h2>
      <Results query={rules} empty={!items.length}>
        {items.map((r) => (
          <div key={r.id} className="o-card">
            <div className="o-row">
              <strong>{r.name}</strong> v{r.version} <span className="o-grow" />
              {settings.data && !allowed.includes(r.action) && (
                <Badge value="blocked" label={t('动作未授权', 'Action denied')} />
              )}
              {v2 && admin && (
                <>
                  <button type="button" disabled={!!editing || !allowed.includes(r.action)} onClick={() => edit(r)}>
                    {t('编辑', 'Edit')}
                  </button>
                  <ReasonButton
                    path={`/automations/${r.id}/archive`}
                    target={r.name}
                    label={t('归档规则', 'Archive rule')}
                    body={{ version: r.version }}
                  />
                </>
              )}
              <Toggle item={r} base="/automations" blocked={!allowed.includes(r.action)} />
            </div>
            <p>
              {t(triggers[r.trigger] ?? r.trigger, r.trigger)} · {Object.values(r.condition).join(', ')} →{' '}
              {t(actions[r.action][0], v2 ? actions[r.action][1] : r.action)} · {r.targetId ? who(r.targetId) : r.value}
            </p>
          </div>
        ))}
      </Results>
      {archived.length > 0 && (
        <details>
          <summary>
            {t('已归档规则', 'Archived rules')} · {archived.length}
          </summary>
          {archived.map((r) => (
            <p key={r.id}>
              {r.name} · v{r.version}
            </p>
          ))}
        </details>
      )}
      <h2>{t('执行历史', 'Rule history')}</h2>
      <Results query={history} empty={!attempts.length}>
        {attempts.map((h) => {
          const rule = scoped.find((r) => r.id === h.ruleId)
          return (
            <div key={h.id} className="o-line">
              <div className="o-row">
                <strong>{h.ruleName ?? rule?.name ?? h.ruleId}</strong> v{h.version} <IssueLink id={h.issueId} />
                <Badge value={h.status} />
                {date(h.createdAt)} · ×{h.attempts} {h.error}
                {admin && h.status === 'failed' && rule?.enabled && h.version === rule.version && (
                  <button
                    type="button"
                    disabled={!allowed.includes(rule.action)}
                    onClick={() => void save(`/automations/history/${h.id}/retry`, {})}
                  >
                    {t('重试', 'Retry')}
                  </button>
                )}
              </div>
              {v2 && (
                <p>
                  {t('触发者', 'Initiator')} · {identity(h.initiatorId)} · {t('执行者', 'Actor')} ·{' '}
                  {identity(h.actorId)}
                </p>
              )}
              <p>
                {t('根事件', 'Root event')} {h.rootId} · {h.eventId}
              </p>
            </div>
          )
        })}
      </Results>
    </>
  )
}
function RuleForm({
  allowed,
  editing,
  close,
}: {
  allowed: AutomationAction[]
  editing: Rule | undefined
  close: () => void
}) {
  const { t, save, project, client } = useOps()
  const [selected, setAction] = useState<AutomationAction | undefined>(editing?.action)
  const action = selected ?? allowed[0]
  if (!action) return null
  const existing = editing?.action === action ? editing : undefined
  const target = ['notify', 'wake', 'assign', 'review'].includes(action)
  const options = action === 'priority' ? priorities : action === 'transition' ? project.statuses : null
  return (
    <form
      className="o-card o-stack"
      onSubmit={async (e) => {
        const form = e.currentTarget,
          f = fields(e)
        const condition = Object.fromEntries(
          ['type', 'status', 'priority'].filter((k) => text(f, k)).map((k) => [k, text(f, k)]),
        )
        if (
          await save(editing ? `/automations/${editing.id}/revise` : '/automations', {
            name: text(f, 'name'),
            ...(editing ? { version: editing.version } : { projectId: project.id }),
            trigger: text(f, 'trigger'),
            action,
            condition,
            ...(target
              ? { targetId: text(f, 'targetId'), value: existing?.value ?? undefined }
              : { value: text(f, 'value') }),
          })
        ) {
          if (editing) return close()
          form.reset()
          setAction(undefined)
        }
      }}
    >
      <div className="o-form">
        <label>
          {t('规则名称', 'Rule name')}
          <input data-testid="rule-name" name="name" defaultValue={editing?.name} required />
        </label>
        <label>
          {t('触发事件', 'Trigger')}
          <select data-testid="rule-trigger" name="trigger" defaultValue={editing?.trigger}>
            {Object.entries(triggers).map(([v, s]) => (
              <option key={v} value={v}>
                {t(s, v)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('动作', 'Action')}
          <select
            data-testid="rule-action"
            value={action}
            onChange={(e) => setAction(automationAction.parse(e.target.value))}
          >
            {automationAction.options.map((v) => (
              <option key={v} value={v} disabled={!allowed.includes(v)}>
                {t(actions[v][0], client.version === 'v2' ? actions[v][1] : v)}
              </option>
            ))}
          </select>
        </label>
        {target ? (
          <label>
            {t('目标参与者', 'Recipient')}
            <select name="targetId" key={action} defaultValue={existing?.targetId ?? ''} required>
              {client.version === 'v2' && <option value="">{t('选择参与者', 'Select recipient')}</option>}
              <ActorOptions agents={action === 'wake'} />
            </select>
          </label>
        ) : (
          <label htmlFor="rule-value">
            {t('新值', 'Value')}
            {options ? (
              <select id="rule-value" name="value" defaultValue={existing?.value ?? undefined} key={action}>
                {options.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            ) : (
              <input
                id="rule-value"
                name="value"
                defaultValue={existing?.value ?? undefined}
                key={action}
                required
                maxLength={1000}
              />
            )}
          </label>
        )}
        <button
          type="submit"
          className="o-primary"
          disabled={!allowed.includes(action)}
          data-testid={editing ? 'rule-save' : 'rule-create'}
        >
          {editing ? t('保存修改', 'Save changes') : t('创建规则', 'Create rule')}
        </button>
        {editing && (
          <button type="button" onClick={close}>
            {t('取消编辑', 'Cancel edit')}
          </button>
        )}
      </div>
      <details>
        <summary>{t('限定触发条件', 'Limit by issue fields')}</summary>
        <div className="o-form">
          {(
            [
              ['type', t('类型', 'Type'), issueTypes],
              ['status', t('状态', 'Status'), project.statuses],
              ['priority', t('优先级', 'Priority'), priorities],
            ] as const
          ).map(([key, title, values]) => (
            <label key={key}>
              {title}
              <select name={key} defaultValue={editing?.condition[key] ?? ''}>
                <option value="">{t('不限', 'Any')}</option>
                {values.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
          ))}
        </div>
      </details>
    </form>
  )
}
function Webhooks() {
  const { t, save, project, date } = useOps()
  const [out, setOut] = useState(false)
  const hooks = useRows<Hook>('/webhooks')
  const items = hooks.items.filter((h) => h.projectId === project.id)
  const logs = useRows<Attempt & { hookId: string }>('/deliveries', true)
  const attempts = logs.items.filter((l) => items.some((h) => h.id === l.hookId))
  return (
    <>
      <form
        className="o-card o-form"
        onSubmit={async (e) => {
          const form = e.currentTarget,
            f = fields(e)
          if (
            await save('/webhooks', {
              name: text(f, 'name'),
              projectId: project.id,
              direction: out ? 'out' : 'in',
              ...(out && { url: text(f, 'url'), events: f.getAll('events') }),
            })
          )
            form.reset()
        }}
      >
        <label>
          {t('名称', 'Name')}
          <input name="name" required />
        </label>
        <label>
          {t('方向', 'Direction')}
          <select value={out ? 'out' : 'in'} onChange={(e) => setOut(e.target.value === 'out')}>
            <option value="in">{t('入站', 'Inbound')}</option>
            <option value="out">{t('出站', 'Outbound')}</option>
          </select>
        </label>
        {out && (
          <>
            <label>
              HTTPS URL
              <input type="url" name="url" required pattern="https://.+" />
            </label>
            <label>
              {t('事件，可多选', 'Events, multiple')}
              <select required multiple name="events">
                {Object.entries(triggers).map(([v, s]) => (
                  <option key={v} value={v}>
                    {t(s, v)}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        <button type="submit" className="o-primary">
          {t('创建 Webhook', 'Create webhook')}
        </button>
      </form>
      <Results query={hooks} empty={!items.length}>
        {items.map((h) => (
          <div key={h.id} className="o-card">
            <div className="o-row">
              <strong>{h.name}</strong>
              {h.direction}
              <span className="o-grow" />
              <Toggle item={h} base="/webhooks" />
            </div>
            <p>
              {h.direction === 'in' ? `POST /api/v1/webhooks/${h.id}/receive` : `${h.url} · ${h.events.join(', ')}`}
            </p>
          </div>
        ))}
      </Results>
      <h2>{t('投递历史', 'Deliveries')}</h2>
      <Results query={logs} empty={!attempts.length}>
        {attempts.map((l) => {
          const h = items.find((i) => i.id === l.hookId)
          if (!h) return null
          return (
            <div className="o-line o-row" key={l.id}>
              {h.name}
              <Badge value={l.status} />
              {date(l.createdAt)} · ×{l.attempts} {l.error}
              <code>{l.eventId}</code>
              {h.enabled && h.direction === 'out' && l.status !== 'pending' && (
                <button
                  type="button"
                  onClick={() => {
                    if (confirm(`${h.name} · ${t('重放此事件？', 'Replay event?')} ${l.eventId}`))
                      void save(`/deliveries/${l.id}/replay`, {})
                  }}
                >
                  {t('重放', 'Replay')}
                </button>
              )}
            </div>
          )
        })}
      </Results>
    </>
  )
}
function GitHub() {
  const { t, project, save } = useOps()
  const repos = useRows<Repo>('/github')
  const items = repos.items.filter((r) => r.projectId === project.id)
  return (
    <>
      <form
        className="o-card o-form"
        onSubmit={async (e) => {
          const form = e.currentTarget,
            f = fields(e)
          if (
            await save('/github', {
              repository: text(f, 'repository'),
              projectId: project.id,
              tokenEnv: text(f, 'env'),
            })
          )
            form.reset()
        }}
      >
        <label>
          {t('已授权仓库', 'Authorized repository')}
          <input name="repository" placeholder="owner/repo" required />
        </label>
        <label>
          {t('服务端变量名，勿填密钥', 'Server variable name, not a token')}
          <input name="env" required defaultValue="GITHUB_TOKEN" pattern="GITHUB_TOKEN(_[A-Z0-9_]+)?" />
        </label>
        <button type="submit" className="o-primary">
          {t('绑定仓库', 'Bind repository')}
        </button>
      </form>
      <Results query={repos} empty={!items.length}>
        {items.map((r) => (
          <Repository key={r.id} repo={r} />
        ))}
      </Results>
    </>
  )
}
function Repository({ repo }: { repo: Repo }) {
  const { t, save } = useOps()
  const [pr, setPr] = useState(true)
  const path = `/github/${repo.id}`
  const history = useRows<Snapshot>(`${path}/history`)
  return (
    <div className="o-card o-stack">
      <div className="o-row">
        <strong>{repo.repository}</strong>
        {repo.tokenEnv}
        <span className="o-grow" />
        <Toggle item={repo} base="/github" />
      </div>
      {repo.enabled && (
        <form
          className="o-form"
          onSubmit={(e) => {
            const f = fields(e)
            void save(`${path}/sync`, {
              issueId: text(f, 'issueId'),
              ...(pr ? { pr: Number(text(f, 'ref')) } : { ref: text(f, 'ref') }),
            })
          }}
        >
          <IssueSelect />
          <label>
            {t('同步对象', 'Source')}
            <select value={pr ? 'pr' : 'ref'} onChange={(e) => setPr(e.target.value === 'pr')}>
              <option value="pr">PR</option>
              <option value="ref">{t('分支或提交', 'Branch or commit')}</option>
            </select>
          </label>
          <label>
            {pr ? 'PR #' : 'Ref'}
            <input key={String(pr)} required type={pr ? 'number' : 'text'} min="1" name="ref" />
          </label>
          <button type="submit">{t('同步检查', 'Sync checks')}</button>
        </form>
      )}
      <Results query={history} empty={!history.items.length}>
        {history.items.map((s) => (
          <div className="o-line" key={s.id}>
            <div className="o-row">
              <IssueLink id={s.issueId} />
              {s.pr && `#${s.pr}`} {s.branch}
              <Badge value={s.state} />
              <code>{s.sha}</code>
            </div>
            {Array.from(s.checks.entries(), ([i, c]) => (
              <p key={`${c.name}-${i}`}>
                {c.name} · {c.conclusion ?? c.status}
              </p>
            ))}
          </div>
        ))}
      </Results>
    </div>
  )
}
