import { useState } from 'react'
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
  name: string
  trigger: string
  action: string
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
const actions: Record<string, string> = {
  notify: '通知',
  wake: '唤醒',
  assign: '指派',
  review: '请求评审',
  comment: '添加评论',
  priority: '修改优先级',
  transition: '转换状态',
  title: '修改标题',
}
export function Automation() {
  const { t, admin } = useOps()
  if (!admin) return <Rules />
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
function Toggle({ item, base }: { item: Toggleable; base: string }) {
  const { save, t, admin } = useOps()
  return (
    <>
      <Badge value={item.enabled ? 'enabled' : 'disabled'} />
      {admin && (
        <button type="button" onClick={() => void save(`${base}/${item.id}`, { enabled: !item.enabled }, 'PATCH')}>
          {item.enabled ? t('禁用', 'Disable') : t('启用', 'Enable')}
        </button>
      )}
    </>
  )
}
function Rules() {
  const { t, admin, who, project, date, save } = useOps()
  const rules = useRows<Rule>('/automations')
  const items = rules.items.filter((r) => r.projectId === project.id)
  const history = useRows<Attempt & { ruleId: string; version: number; issueId: string; rootId: string }>(
    '/automations/history',
    true,
  )
  const controls = useRows<{ projectId: string | null; paused: boolean; reason: string }>('/automation/control', true)
  const attempts = history.items.filter((h) => items.some((i) => i.id === h.ruleId))
  return (
    <>
      <Results query={controls} empty={false}>
        <div className="o-grid">
          {[project.id, null].map((id) => {
            const current = controls.items.find((c) => c.projectId === id)
            const target = id ? project.name : t('整个工作空间', 'Entire workspace')
            return (
              <div key={id ?? 'all'} className="o-card">
                <div className="o-row">
                  <strong>{target}</strong>
                  <Badge value={current?.paused ? 'paused' : 'active'} />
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
      {admin && <RuleForm />}
      <h2>{t('项目规则', 'Project rules')}</h2>
      <Results query={rules} empty={!items.length}>
        {items.map((r) => (
          <div key={r.id} className="o-card">
            <div className="o-row">
              <strong>{r.name}</strong> v{r.version} <span className="o-grow" />
              <Toggle item={r} base="/automations" />
            </div>
            <p>
              {t(triggers[r.trigger] ?? r.trigger, r.trigger)} · {Object.values(r.condition).join(', ')} →{' '}
              {t(actions[r.action] ?? r.action, r.action)} · {r.targetId ? who(r.targetId) : r.value}
            </p>
          </div>
        ))}
      </Results>
      <h2>{t('执行历史', 'Rule history')}</h2>
      <Results query={history} empty={!attempts.length}>
        {attempts.map((h) => {
          const rule = items.find((r) => r.id === h.ruleId)
          if (!rule) return null
          return (
            <div key={h.id} className="o-line">
              <div className="o-row">
                <strong>{rule.name}</strong> v{h.version} <IssueLink id={h.issueId} />
                <Badge value={h.status} />
                {date(h.createdAt)} · ×{h.attempts} {h.error}
                {admin && h.status === 'failed' && rule.enabled && h.version === rule.version && (
                  <button type="button" onClick={() => void save(`/automations/history/${h.id}/retry`, {})}>
                    {t('重试', 'Retry')}
                  </button>
                )}
              </div>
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
function RuleForm() {
  const { t, save, project } = useOps()
  const [action, setAction] = useState('notify')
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
          await save('/automations', {
            name: text(f, 'name'),
            projectId: project.id,
            trigger: text(f, 'trigger'),
            action,
            condition,
            ...(target ? { targetId: text(f, 'targetId') } : { value: text(f, 'value') }),
          })
        ) {
          form.reset()
          setAction('notify')
        }
      }}
    >
      <div className="o-form">
        <label>
          {t('规则名称', 'Rule name')}
          <input data-testid="rule-name" name="name" required />
        </label>
        <label>
          {t('触发事件', 'Trigger')}
          <select data-testid="rule-trigger" name="trigger">
            {Object.entries(triggers).map(([v, s]) => (
              <option key={v} value={v}>
                {t(s, v)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('动作', 'Action')}
          <select data-testid="rule-action" value={action} onChange={(e) => setAction(e.target.value)}>
            {Object.entries(actions).map(([v, s]) => (
              <option key={v} value={v}>
                {t(s, v)}
              </option>
            ))}
          </select>
        </label>
        {target ? (
          <label>
            {t('目标参与者', 'Recipient')}
            <select name="targetId" required>
              <ActorOptions agents={action === 'wake'} />
            </select>
          </label>
        ) : (
          <label htmlFor="rule-value">
            {t('新值', 'Value')}
            {options ? (
              <select id="rule-value" name="value" key={action}>
                {options.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            ) : (
              <input id="rule-value" name="value" required maxLength={1000} />
            )}
          </label>
        )}
        <button type="submit" className="o-primary" data-testid="rule-create">
          {t('创建规则', 'Create rule')}
        </button>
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
              <select name={key}>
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
