import { useQuery } from '@tanstack/react-query'
import { type FormEvent, useRef, useState } from 'react'
import { idempotencyKey } from '../../idempotency.ts'
import AgentList from '../../runners/AgentList.tsx'
import type { Onboarding } from '../../runners/model.ts'
import { Notice, useAction, useGet } from '../../ui.tsx'
import type { BotPanel, BotPanelProps } from '../panel.ts'

type Revision = {
  agentId: string
  version: number
  config: {
    name: string
    model: string
    enabled: boolean
    priority: number
    mode: string
    slots: number
    connectionId: string
  }
}
type Routing = {
  revisions: Revision[]
  connections: {
    id: string
    state: string
    spec: { provider: string; engine: string; models: string[]; auth: string }
  }[]
  budget: { dailyRuns: number; slots: number } | null
  bindings: { id: string; agentId: string; runnerId: string; projectId: string; state: string; validUntil: string }[]
}
type Device = {
  owned: boolean
  id: string
  name: string
  paired: boolean
  revoked: boolean
  trust: number
  lastSeen: string | null
}
type Candidate = {
  agentId: string
  bindingId: string | null
  name: string
  configVersion: number
  reason: string | null
  engine: string
  model: string
  free: number
}

function RoutingPanel(props: BotPanelProps) {
  if (!props.canManage || props.bot.state === 'archived')
    return (
      <p>
        {props.t(
          '执行配置仅对可管理此 Bot 的成员开放。',
          'Only maintainers and admins can manage routing for an unarchived Bot.',
        )}
      </p>
    )
  return <AgentPanel key={props.bot.id} {...props} />
}
function AgentPanel(props: BotPanelProps) {
  const advanced = useRef<HTMLDetailsElement>(null)
  const [open, setOpen] = useState(false)
  return (
    <div className="w-stack">
      <AgentList
        {...props}
        advanced={() => {
          if (advanced.current) {
            advanced.current.open = true
            advanced.current.scrollIntoView()
          }
        }}
      />
      <details ref={advanced} className="r-card" onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary data-testid="routing-advanced">
          {props.t('高级手动配置与路由预览', 'Advanced manual setup & route preview')}
        </summary>
        {open && (
          <div className="r-body">
            <Settings {...props} />
          </div>
        )}
      </details>
    </div>
  )
}
function Settings({ bot, project, admin, t, client, notify, actor }: BotPanelProps) {
  const root = '/bots/' + bot.id
  const action = useAction()
  const [auth, setAuth] = useState('local')
  const [mode, setMode] = useState('Auto')
  const [selected, select] = useState('')
  const [pairing, setPairing] = useState<{ id: string; pairCode: string } | null>(null)
  const config = useGet<Routing>(client, root + '/routing')
  const devices = useGet<{ items: Device[] }>(client, '/devices')
  const placements = useQuery({
    queryKey: [client.workspace, actor.id, root + '/onboarding'],
    queryFn: () => client.get<Onboarding>(root + '/onboarding'),
  })
  const query = new URLSearchParams({ mode })
  if (project) query.set('projectId', project.id)
  if (selected && mode !== 'Auto') query.set('agentId', selected)
  const preview = useGet<{ items: Candidate[]; selected: Candidate | null }>(client, root + '/route?' + query)
  function reload() {
    void placements.refetch()
    void config.refetch()
    void preview.refetch()
    void devices.refetch()
  }
  function save(path: string, body: object, method = 'POST', linkRunner?: FormDataEntryValue | null) {
    void action.run(async () => {
      if (linkRunner) await client.v2('POST', root + '/runners', { runnerId: linkRunner }, idempotencyKey())
      const result = await client.v2<{ id: string; pairCode?: string }>(method, path, body, idempotencyKey())
      setPairing(result.pairCode ? { id: result.id, pairCode: result.pairCode } : null)
      reload()
      notify(t('执行配置已更新', 'Routing updated'))
    })
  }
  function submit(fn: (form: FormData) => void) {
    return (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault()
      fn(new FormData(e.currentTarget))
    }
  }
  const data = config.data
  if (!data) return config.error ? <Notice error={config.error} retry={reload} /> : <p>{t('加载中…', 'Loading…')}</p>
  const agents = data.revisions.filter((r, i, rows) => rows[i - 1]?.agentId !== r.agentId)
  const available = devices.data?.items.filter((d) => d.owned && d.paired && !d.revoked) ?? []
  const manual =
    placements.data?.agents.filter(
      (a) => a.manual !== false && a.state === 'active' && available.some((d) => d.id === a.runnerId),
    ) ?? []
  const agentOptions = agents.map((r) => (
    <option key={r.agentId} value={r.agentId}>
      {r.config.name} · v{r.version}
    </option>
  ))
  const saveLabel = t('保存', 'Save')
  const newLabel = t('添加', 'Add')
  return (
    <div className="w-stack" style={{ overflowWrap: 'anywhere' }}>
      <div className="w-row wrap">
        <h3 className="w-grow">
          {t('路由预览', 'Route preview')} · {project?.name ?? bot.name}
        </h3>
        <button type="button" className="w-btn" onClick={reload}>
          {t('重新检查', 'Recheck')}
        </button>
      </div>
      <Notice error={action.error || config.error || devices.error || preview.error} retry={reload} />
      <div className="b-fields">
        <label>
          {t('选择策略', 'Selection')}
          <select value={mode} onChange={(e) => setMode(e.target.value)}>
            {['Auto', 'Preferred', 'Required'].map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <label>
          Agent
          <select value={selected} disabled={mode === 'Auto'} onChange={(e) => select(e.target.value)}>
            <option value="">{t('不限', 'Any')}</option>
            {agentOptions}
          </select>
        </label>
      </div>
      <div className="b-note" data-testid="routing-preview">
        <strong>{preview.data?.selected?.name ?? t('暂无可用配置', 'No eligible route')}</strong> ·{' '}
        {t('仅预览，不占用槽位或调用模型。', 'Preview only. No slots reserved or models called.')}
        {preview.data?.items.map((r) => (
          <div key={r.bindingId ?? r.agentId}>
            {r.name} v{r.configVersion} · {r.engine} / {r.model} ·{' '}
            {r.reason ?? `${t('空闲槽位', 'Free slots')} ${r.free}`}
          </div>
        ))}
      </div>
      <section className="w-stack">
        <h3>{t('模型连接', 'Model connections')}</h3>
        {data.connections.map((c) => (
          <div className="w-row wrap" key={c.id}>
            <span className="w-grow">
              {c.spec.provider} · {c.spec.engine} / {c.spec.models.join(', ')} · {c.spec.auth} · {c.state}
            </span>
            {admin && c.state !== 'revoked' && (
              <button
                type="button"
                className="w-btn"
                disabled={action.busy}
                onClick={() =>
                  save(`${root}/connections/${c.id}`, { state: c.state === 'active' ? 'expired' : 'active' }, 'PATCH')
                }
              >
                {c.state === 'active' ? t('停用', 'Disable') : t('恢复', 'Restore')}
              </button>
            )}
          </div>
        ))}
        {admin && (
          <form
            className="w-row wrap"
            onSubmit={submit((f) =>
              save(root + '/connections', {
                engine: f.get('engine'),
                provider: f.get('provider'),
                models: [f.get('model')],
                auth,
                ...(auth === 'apiKey' ? { secretRef: f.get('secretRef') } : {}),
              }),
            )}
          >
            <label>
              {t('认证方式', 'Authentication')}
              <select data-testid="routing-auth" value={auth} onChange={(e) => setAuth(e.target.value)}>
                <option value="local">{t('本机登录', 'Local login')}</option>
                <option value="apiKey">{t('API 密钥引用', 'API key reference')}</option>
              </select>
            </label>
            {auth === 'apiKey' && (
              <label>
                {t('引用 ID（UUID，非密钥）', 'Reference ID (UUID, not a key)')}
                <input
                  name="secretRef"
                  maxLength={36}
                  autoComplete="off"
                  required
                  pattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
                />
              </label>
            )}
            <label>
              {t('执行引擎', 'Engine')}
              <select name="engine">
                <option value="codex">Codex</option>
                <option value="claude">Claude Code</option>
                <option value="gemini">Gemini CLI</option>
                <option value="opencode">OpenCode</option>
              </select>
            </label>
            <label>
              {t('提供方', 'Provider')}
              <input name="provider" required maxLength={100} />
            </label>
            <label>
              {t('模型', 'Model')}
              <input name="model" required defaultValue="default" />
            </label>
            <button className="w-btn" type="submit" disabled={action.busy} data-testid="routing-connect">
              {newLabel}
            </button>
            <p>
              {t(
                '独立 Runner 需要 API 密钥引用和 worktree 模式。密钥只在设备上配置。',
                'Standalone Runner requires an API key reference and worktree mode. Keep the key on the device.',
              )}
            </p>
          </form>
        )}
      </section>
      <section className="w-stack">
        <h3>{t('执行配置', 'Agents')}</h3>
        {agents.map(({ agentId, version, config: a }) => {
          const path = `${root}/agents/${agentId}`
          return (
            <details key={agentId + version}>
              <summary>
                {a.name} · v{version} · {a.model} · {a.enabled ? t('启用', 'Enabled') : t('停用', 'Disabled')}
              </summary>
              <form
                className="w-row wrap"
                onSubmit={submit((f) =>
                  save(path, { version, name: f.get('name'), priority: Number(f.get('priority')) }, 'PATCH'),
                )}
              >
                <label>
                  {t('名称', 'Name')}
                  <input required name="name" defaultValue={a.name} />
                </label>
                <label>
                  {t('优先级', 'Priority')}
                  <input name="priority" type="number" min="0" max="100" required defaultValue={a.priority} />
                </label>
                <button type="submit" className="w-btn" disabled={action.busy}>
                  {saveLabel}
                </button>
                <button
                  type="button"
                  className="w-btn"
                  disabled={action.busy}
                  onClick={() => save(path, { version, enabled: !a.enabled }, 'PATCH')}
                >
                  {a.enabled ? t('停用', 'Disable') : t('启用', 'Enable')}
                </button>
              </form>
              {data.revisions
                .filter((r) => r.agentId === agentId && r.version !== version)
                .map((r) => (
                  <div className="w-row wrap" key={r.version}>
                    v{r.version} · {r.config.name} · {r.config.model} · {r.config.mode}
                    <button
                      type="button"
                      className="w-btn flat"
                      disabled={action.busy}
                      onClick={() => save(path, { version, restoreVersion: r.version }, 'PATCH')}
                    >
                      {t('恢复为新版本', 'Restore as new revision')}
                    </button>
                  </div>
                ))}
            </details>
          )
        })}
        {data.connections.some((c) => c.state === 'active') ? (
          <form
            className="w-row wrap"
            onSubmit={submit((f) => {
              const [connectionId, ...modelParts] = String(f.get('connection')).split('/')
              const model = modelParts.join('/')
              save(
                root + '/agents',
                {
                  runnerId: f.get('runnerId'),
                  manualProfile: f.get('manualProfile') || undefined,
                  connectionId,
                  model,
                  name: f.get('name'),
                  mode: f.get('mode'),
                  slots: Number(f.get('slots')),
                },
                'POST',
                f.get('runnerId'),
              )
            })}
          >
            <label>
              Runner
              <select required data-testid="routing-agent-runner" name="runnerId">
                {available.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('本机配置标识（可选）', 'Local profile (optional)')}
              <input
                data-testid="routing-agent-profile"
                name="manualProfile"
                maxLength={100}
                pattern="[A-Za-z0-9][A-Za-z0-9_.\-]*"
              />
            </label>
            <label>
              {t('名称', 'Name')}
              <input name="name" required maxLength={100} data-testid="routing-agent-name" />
            </label>
            <label>
              {t('连接', 'Connection')}
              <select name="connection">
                {data.connections
                  .filter((c) => c.state === 'active')
                  .flatMap((c) =>
                    c.spec.models.map((m) => (
                      <option key={c.id + m} value={c.id + '/' + m}>
                        {c.spec.provider} · {c.spec.engine} / {m} · {c.spec.auth}
                      </option>
                    )),
                  )}
              </select>
            </label>
            <label>
              {t('工作区', 'Workspace')}
              <select name="mode">
                <option>scratch</option>
                <option>worktree</option>
                <option>checkout</option>
              </select>
            </label>
            <label>
              {t('槽位', 'Slots')}
              <input name="slots" type="number" min="1" max="64" required defaultValue="1" />
            </label>
            <button className="w-btn primary" type="submit" data-testid="routing-agent-create" disabled={action.busy}>
              {t('添加 Agent', 'Add Agent')}
            </button>
          </form>
        ) : (
          <p>{t('先登记可用的模型连接。', 'Register a model connection first.')}</p>
        )}
      </section>
      {admin && (
        <>
          <section className="w-stack">
            <h3>{t('启动预算', 'Start budget')}</h3>
            <form
              className="w-row wrap"
              onSubmit={submit((f) =>
                save(root + '/budget', { dailyRuns: Number(f.get('dailyRuns')), slots: Number(f.get('slots')) }, 'PUT'),
              )}
            >
              <label>
                {t('每日次数（UTC）', 'Daily runs (UTC)')}
                <input
                  type="number"
                  min="0"
                  max="100000"
                  name="dailyRuns"
                  required
                  defaultValue={data.budget?.dailyRuns}
                />
              </label>
              <label>
                {t('并发上限', 'Concurrent runs')}
                <input type="number" min="1" max="64" name="slots" required defaultValue={data.budget?.slots ?? 1} />
              </label>
              <button className="w-btn" type="submit" disabled={action.busy}>
                {saveLabel}
              </button>
            </form>
          </section>
          <section className="w-stack">
            <h3>{t('我的运行端', 'My devices')}</h3>
            {devices.data?.items
              .filter((d) => d.owned)
              .map((d) => (
                <div key={d.id} className="w-row wrap">
                  <span className="w-grow">
                    {d.name} · T{d.trust} ·{' '}
                    {d.revoked ? t('已撤销', 'Revoked') : d.paired ? t('已配对', 'Paired') : t('待配对', 'Not paired')}
                  </span>
                  {!d.revoked &&
                    (['rotate', 'revoke'] as const).map((actionName) => (
                      <button
                        type="button"
                        key={actionName}
                        className="w-btn"
                        disabled={action.busy}
                        onClick={() => {
                          if (confirm(t('旧凭证将立即失效。继续？', 'Invalidate the current credential now?')))
                            save('/devices/' + d.id, { action: actionName }, 'PATCH')
                        }}
                      >
                        {actionName === 'rotate' ? t('重新配对', 'Re-pair') : t('撤销', 'Revoke')}
                      </button>
                    ))}
                </div>
              ))}
            <form
              className="w-row wrap"
              onSubmit={submit((f) =>
                save('/devices', { name: f.get('name'), purpose: f.get('purpose'), trust: Number(f.get('trust')) }),
              )}
            >
              <label>
                {t('设备名称', 'Device name')}
                <input name="name" required />
              </label>
              <label>
                {t('用途', 'Purpose')}
                <select name="purpose">
                  {['personal', 'shared', 'dedicated', 'temporary'].map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>
              </label>
              <label>
                {t('信任等级', 'Trust')}
                <select name="trust" defaultValue="1">
                  {[0, 1, 2, 3, 4].map((n) => (
                    <option key={n} value={n}>
                      T{n}
                    </option>
                  ))}
                </select>
              </label>
              <button className="w-btn" type="submit" disabled={action.busy}>
                {t('生成配对码', 'Issue pairing code')}
              </button>
            </form>
            {pairing && (
              <div className="b-note">
                {t('在设备上使用一次，10 分钟内有效。', 'Use once on the device within 10 minutes.')}{' '}
                <code>{pairing.id}</code>
                <button
                  className="w-btn"
                  type="button"
                  onClick={() =>
                    action.run(async () => {
                      await navigator.clipboard.writeText(pairing.pairCode)
                      setPairing(null)
                      notify(t('已复制配对码', 'Pairing code copied'))
                    })
                  }
                >
                  {t('复制配对码', 'Copy pairing code')}
                </button>
              </div>
            )}
          </section>
        </>
      )}
      <section className="w-stack">
        <h3>{t('项目绑定', 'Project bindings')}</h3>
        {data.bindings
          .filter((b) => b.projectId === project?.id)
          .map((b) => (
            <div key={b.id} className="w-row wrap">
              <span className="w-grow">
                {agents.find((a) => a.agentId === b.agentId)?.config.name} ·{' '}
                {devices.data?.items.find((d) => d.id === b.runnerId)?.name ?? b.runnerId} · {b.state} ·{' '}
                {new Date(b.validUntil).toLocaleDateString()}
                <br />
                <code>{b.id}</code>
              </span>
              {admin && b.state !== 'revoked' && (
                <button
                  type="button"
                  className="w-btn"
                  disabled={action.busy}
                  onClick={() =>
                    save(`${root}/bindings/${b.id}`, { state: b.state === 'active' ? 'paused' : 'active' }, 'PATCH')
                  }
                >
                  {b.state === 'active' ? t('暂停', 'Pause') : t('恢复', 'Resume')}
                </button>
              )}
            </div>
          ))}
        {admin && project && manual.length > 0 ? (
          <form
            className="w-row wrap"
            onSubmit={submit((f) =>
              save(root + '/bindings', {
                agentId: f.get('agentId'),
                runnerId: manual.find((a) => a.agentId === f.get('agentId'))?.runnerId,
                projectId: project.id,
              }),
            )}
          >
            <label>
              Agent
              <select name="agentId" required>
                {manual.map((a) => (
                  <option key={a.agentId} value={a.agentId}>
                    {a.name} · {available.find((d) => d.id === a.runnerId)?.name}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" className="w-btn" disabled={action.busy}>
              {t('绑定 7 天', 'Bind for 7 days')} · {project.name}
            </button>
          </form>
        ) : null}
        <p>
          {t(
            '选择项目并配对设备后可绑定。设备须独立同意绑定并上报隔离能力。',
            'Choose a project and pair a device before binding. The device must approve each binding and report isolation controls.',
          )}
        </p>
      </section>
    </div>
  )
}
export default { id: 'routing', order: 3, label: ['Agent', 'Agent'], Component: RoutingPanel } satisfies BotPanel
