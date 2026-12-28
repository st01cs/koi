import { useEffect, useRef, useState } from 'react'
import type { RuntimeView } from '../../runner/desktop-runtime.ts'

type Props = {
  selected?: string | undefined
  page: 'agents' | 'pending' | 'permissions' | 'tools' | 'running' | 'history'
  zh: boolean
  call: (input: unknown) => Promise<unknown>
}
const labels = {
  work: ['已列项目的隔离工作项', 'Isolated work for listed projects'],
  background: ['后台执行（受额度限制）', 'Background work subject to quota'],
  device: ['设备', 'Device'],
  tool: ['工具', 'Tool'],
  account: ['账号', 'Account'],
  model: ['模型', 'Model'],
  read: ['读取指令', 'Read instructions'],
  isolatedWrite: ['隔离写入', 'Isolated writes'],
  command: ['运行命令', 'Commands'],
  network: ['网络', 'Network'],
  pending: ['待批准', 'Pending'],
  approved: ['已批准', 'Approved'],
  revoked: ['已撤销', 'Revoked'],
  denied: ['已拒绝', 'Denied'],
  expired: ['已过期', 'Expired'],
  withdrawn: ['已撤回', 'Withdrawn'],
  online: ['在线', 'Online'],
  offline: ['连接失败', 'Connection failed'],
  paused: ['已暂停', 'Paused'],
  completed: ['本机完成', 'Completed locally'],
  active: ['运行中', 'Running'],
  failed: ['失败', 'Failed'],
  cancelled: ['已取消', 'Cancelled'],
  waiting: ['等待回执', 'Awaiting receipt'],
  passed: ['平台已接收', 'Received by platform'],
  detached: ['原连接已断开', 'Disconnected'],
  discarded: ['本机回复已丢弃', 'Local reply discarded'],
  interrupted: ['本机进程已退出，业务结果待核实', 'Local process ended, outcome unverified'],
  unknown: ['结果未知', 'Outcome unknown'],
  ready: ['已识别配置，尚未实测', 'Configuration found, not tested'],
  login: ['未找到可用的本机配置', 'No usable local configuration'],
  unsupported: ['不支持自定义地址', 'Custom endpoint unsupported'],
}
export function Runtime({ page, zh, call, selected }: Props) {
  const t = (cn: string, en: string) => (zh ? cn : en)
  const label = (key: string) => (Object.hasOwn(labels, key) ? labels[key as keyof typeof labels][zh ? 0 : 1] : key)
  const [query, search] = useState('')
  const [held, hold] = useState<RuntimeView['running']>()
  const [view, setView] = useState<RuntimeView>()
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const request = useRef(call)
  const sequence = useRef(0)
  const changing = useRef(false)
  useEffect(() => {
    request.current = call
  }, [call])
  async function act(input: unknown) {
    if (changing.current) return
    changing.current = true
    setBusy(true)
    setError(false)
    const id = ++sequence.current
    try {
      const data = (await request.current(input)) as RuntimeView
      if (sequence.current === id) setView(data)
    } catch {
      setError(true)
    } finally {
      changing.current = false
      setBusy(false)
    }
  }
  useEffect(() => {
    let loading = false
    async function load() {
      if (loading || changing.current) return
      loading = true
      const id = ++sequence.current
      try {
        const data = (await request.current({ action: 'status' })) as RuntimeView
        if (id === sequence.current) setView(data)
      } catch {
        if (id === sequence.current) setView(undefined)
      } finally {
        loading = false
      }
    }
    void load()
    const timer = setInterval(load, 3000)
    return () => {
      clearInterval(timer)
      sequence.current++
    }
  }, [])
  const selectedRow = useRef<HTMLDivElement>(null)
  const loaded = !!view
  useEffect(() => {
    if (loaded && selected) selectedRow.current?.scrollIntoView({ block: 'center' })
  }, [loaded, selected])
  const current = view?.running
  const timeline = held && held.id === current?.id ? held : current
  const silent = Date.now() - (current?.activity.at(-1)?.at ?? Date.now())
  const rows =
    view?.requests.filter((r) =>
      page === 'pending' ? r.status === 'pending' : page === 'agents' ? view.agents.some((a) => a.id === r.id) : true,
    ) ?? []
  const agent = (id: string) => view?.agents.find((a) => a.id === id)
  const empty = <p>{t('暂无记录', 'No entries yet')}</p>
  return (
    <div style={{ overflowWrap: 'anywhere' }}>
      <div className="rd-actions">
        <button
          type="button"
          disabled={busy}
          onClick={() => act({ action: view?.enabled ? (page === 'tools' ? 'scan' : 'refresh') : 'status' })}
        >
          {page === 'tools' ? t('重新发现账号', 'Rescan accounts') : t('刷新', 'Refresh')}
        </button>
        {busy && <span role="status">{t('处理中…', 'Working…')}</span>}
      </div>
      {error && (
        <p role="alert">
          {t(
            '操作未完成。请检查连接、账号和系统验证。',
            'Action not completed. Check connection, account and system confirmation.',
          )}
        </p>
      )}
      {!view ? (
        <p role="status">{t('正在连接本机服务…', 'Connecting to local service…')}</p>
      ) : (
        <>
          {!view.enabled && (
            <p>
              {t('完成设置并启用服务后才能连接和执行。', 'Finish setup and enable the service to connect and run.')}
            </p>
          )}
          {page === 'tools' && (
            <section>
              <h2>{t('聊天账号', 'Chat accounts')}</h2>
              <p>
                {t(
                  '优先使用 Runner 本机已有的工具配置和默认模型，无需重复登录或填写密钥。执行前仍需在本机授权。',
                  'Use existing Runner settings and default models without signing in again or entering a key. Execution still requires local approval.',
                )}
              </p>
              {view.profiles.length === 0 && empty}
              {view.profiles.map((p) => (
                <div key={p.key}>
                  <strong>{p.name}</strong> · {label(p.status)}
                  <p>
                    {p.key} · {p.keyEnv === 'Keychain' ? 'Keychain' : t('本机配置', 'Local configuration')}
                  </p>
                </div>
              ))}
              <details>
                <summary>{t('可选：管理空间专用密钥', 'Optional: manage space-specific keys')}</summary>
                <p>
                  {t(
                    '密钥只保存在本机钥匙串。配置名称对所选空间可见。更换设备凭证后需重新关联。',
                    'Keys stay in Keychain. Profile names are visible to the selected space. Reconnect after credential changes.',
                  )}
                </p>
                {view.links.length > 0 ? (
                  <form
                    autoComplete="off"
                    onSubmit={(event) => {
                      event.preventDefault()
                      const form = event.currentTarget
                      const fields = Object.fromEntries(new FormData(form))
                      if (!fields.fixedModel) delete fields.fixedModel
                      form.reset()
                      void act({ action: 'addAccount', ...fields })
                    }}
                  >
                    <fieldset disabled={busy || !!view.running}>
                      <legend>{t('新增独立配置', 'Add a profile')}</legend>
                      <label>
                        {t('空间', 'Space')}
                        <select required name="connection" defaultValue="">
                          <option disabled value="">
                            —
                          </option>
                          {view.links.map((l) => (
                            <option key={l.id} value={l.id}>
                              {l.alias} · {l.baseUrl} · {l.workspace}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        {t('工具', 'Tool')}
                        <select name="engine">
                          {['codex', 'claude', 'gemini', 'opencode'].map((e) => (
                            <option key={e}>{e}</option>
                          ))}
                        </select>
                      </label>
                      <label>
                        {t('配置名称', 'Profile name')}
                        <input name="name" required maxLength={100} />
                      </label>
                      <label>
                        {t(
                          '固定模型（选填，保存后仅允许该模型）',
                          'Pin model (optional, restricts this profile to one model)',
                        )}
                        <input name="fixedModel" maxLength={150} placeholder="OpenCode: openai/model" />
                      </label>
                      <label>
                        API key
                        <input
                          type="password"
                          autoComplete="new-password"
                          name="token"
                          required
                          minLength={12}
                          maxLength={2048}
                        />
                      </label>
                      <button type="submit">{t('验证身份并保存', 'Verify identity and save')}</button>
                    </fieldset>
                  </form>
                ) : (
                  <p>{t('先配对空间，再为其配置密钥。', 'Pair a space before adding a key.')}</p>
                )}
                {view.accounts.map((a) => (
                  <div key={a.id}>
                    <strong>{a.name}</strong> · {a.engine} · {a.fixedModel ?? t('跟随本机', 'Local default')} ·{' '}
                    {view.links.find((l) => l.id === a.connection)?.alias ?? t('已断开', 'Disconnected')}{' '}
                    <button
                      type="button"
                      disabled={busy || !!view.running}
                      onClick={() => act({ action: 'deleteAccount', id: a.id })}
                    >
                      {t('验证并删除本机密钥', 'Verify and delete local key')}
                    </button>
                  </div>
                ))}
              </details>
            </section>
          )}
          {page === 'agents' && (
            <section>
              <h2>{t('平台指派', 'Platform assignments')}</h2>
              {view.devices.map((d) => (
                <p key={d.id}>
                  {d.alias} · {label(d.state)}
                </p>
              ))}
              {view.enabled && !view.isolated && (
                <p role="alert">{t('未确认隔离环境，无法执行。', 'Isolation unconfirmed. Execution blocked.')}</p>
              )}
            </section>
          )}
          {['pending', 'permissions', 'agents'].includes(page) && (
            <>
              {!rows.length && empty}
              {rows.map((r) => {
                const a = agent(r.id)
                return (
                  <section key={r.id}>
                    <div className="rd-line">
                      <strong>{a?.name ?? r.agentId}</strong>
                      <span>{label(r.status)}</span>
                    </div>
                    {a && (
                      <>
                        <p>
                          {a.alias} · {a.bot} · {a.engine} · {a.model}
                          {a.selectedModel !== a.model && ` → ${a.selectedModel}`} · {t('账号', 'Account')} {a.account}
                        </p>
                        {a.repository && (
                          <p>
                            {t('隔离写入仓库副本', 'Write isolated repository copy')} · {a.repository.alias} ·{' '}
                            {a.repository.base}
                          </p>
                        )}
                        {a.projects.length > 0 && (
                          <p>
                            {t('项目', 'Projects')} · {a.projects.join(' · ')}
                          </p>
                        )}
                        <code>
                          {a.profile} · {a.agentId}
                        </code>
                      </>
                    )}
                    {r.expires && (
                      <p>
                        {t('到期', 'Expires')} · {new Date(r.expires).toLocaleString()}
                      </p>
                    )}
                    {r.status === 'pending' && a && page !== 'agents' ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault()
                          const data = new FormData(e.currentTarget)
                          void act({
                            action: 'approve',
                            id: r.id,
                            permissions: data.getAll('permissions'),
                            minutes: Number(data.get('minutes')),
                          })
                        }}
                      >
                        <p>
                          {t(
                            '隔离聊天和测试可能产生费用。工作项与后台执行须另行勾选。',
                            'Isolated chat and tests may incur charges. Work and background processing require explicit selection.',
                          )}
                        </p>
                        <div className="rd-actions">
                          {r.permissions.map((p) => (
                            <label key={p}>
                              <input
                                type="checkbox"
                                name="permissions"
                                value={p}
                                defaultChecked={p !== 'work' && p !== 'background'}
                              />
                              {label(p)}
                            </label>
                          ))}
                        </div>
                        <div className="rd-actions">
                          <select aria-label={t('有效期', 'Duration')} name="minutes">
                            {[15, 60, 1440].map((m) => (
                              <option key={m} value={m}>
                                {m} {t('分钟', 'minutes')}
                              </option>
                            ))}
                          </select>
                          <button type="submit" className="rd-primary" disabled={busy || a.state !== 'online'}>
                            {t('验证并批准', 'Verify and approve')}
                          </button>
                          <button type="button" disabled={busy} onClick={() => act({ action: 'deny', id: r.id })}>
                            {t('拒绝', 'Deny')}
                          </button>
                        </div>
                      </form>
                    ) : (
                      <>
                        <p>{r.permissions.map(label).join(' · ')}</p>
                        {r.status === 'approved' ? (
                          <button type="button" disabled={busy} onClick={() => act({ action: 'revoke', id: r.id })}>
                            {t('撤销授权', 'Revoke')}
                          </button>
                        ) : r.status === 'pending' ? (
                          a ? (
                            <p>{t('请在待处理事项中审批。', 'Review in Needs attention.')}</p>
                          ) : (
                            <button type="button" disabled={busy} onClick={() => act({ action: 'deny', id: r.id })}>
                              {t('拒绝', 'Deny')}
                            </button>
                          )
                        ) : (
                          a && (
                            <button
                              type="button"
                              disabled={busy || a.state !== 'online'}
                              onClick={() => act({ action: 'request', id: r.id })}
                            >
                              {t('重新申请', 'Request again')}
                            </button>
                          )
                        )}
                      </>
                    )}
                  </section>
                )
              })}
            </>
          )}
          {page === 'running' &&
            (view.running ? (
              <section>
                <h2>{agent(view.running.approval)?.name ?? label('active')}</h2>
                <p>
                  {view.running.id} · {Math.floor((Date.now() - view.running.started) / 1000)} s
                </p>
                {silent >= 300000 && (
                  <p role={silent >= 900000 ? 'alert' : 'status'}>
                    {t('暂无可观测活动，未判定失败', 'No observable activity. Failure not assumed.')} ·{' '}
                    {Math.floor(silent / 60000)} min
                  </p>
                )}
                <p>
                  {t(
                    '只读 · 最近 100 条进程事件，仅统计字节，不显示私聊或原始输出。',
                    'Read only · Latest 100 process events. Byte counts only. No private chat or raw output.',
                  )}
                </p>
                <label>
                  {t('搜索事件', 'Search events')}
                  <input type="search" value={query} onChange={(e) => search(e.target.value)} />
                </label>
                <button type="button" onClick={() => hold(held ? undefined : current)}>
                  {held ? t('继续跟随', 'Resume updates') : t('暂停显示', 'Freeze updates')}
                </button>
                <pre>
                  {timeline?.activity
                    .map((e) => `${new Date(e.at).toISOString()} ${e.stream} ${e.bytes} B`)
                    .filter((line) => line.toLowerCase().includes(query.toLowerCase()))
                    .join('\n')}
                </pre>
                <button type="button" disabled={busy} onClick={() => act({ action: 'cancel', id: view.running?.id })}>
                  {t('停止执行', 'Stop run')}
                </button>
              </section>
            ) : (
              empty
            ))}
          {page === 'history' && (
            <section>
              <p>{t('本机结果不代表平台已收到回复。', 'Local completion does not confirm platform delivery.')}</p>
              {!view.history.length && empty}
              <label>
                {t('按编号或状态搜索', 'Search by ID or state')}
                <input type="search" value={query} onChange={(e) => search(e.target.value)} />
              </label>
              {view.history
                .filter((r) => `${r.id} ${r.state} ${label(r.state)}`.toLowerCase().includes(query.toLowerCase()))
                .map((r) => (
                  <div
                    key={r.id}
                    ref={r.id === selected ? selectedRow : undefined}
                    style={r.id === selected ? { outline: '2px solid currentColor' } : undefined}
                  >
                    <strong>{label(r.state)}</strong> · {new Date(r.started).toLocaleString()}
                    <p>{r.id}</p>
                    {r.receipt && (
                      <p>
                        {t('回复交付', 'Reply delivery')} · {label(r.receipt)}
                      </p>
                    )}
                    {r.receipt && ['failed', 'expired', 'detached'].includes(r.receipt) && (
                      <details>
                        <summary>{t('处理未交付回复', 'Review undelivered reply')}</summary>
                        <p>
                          {t(
                            '已停止回传。永久丢弃本机密文不会改变平台记录，不能撤销。',
                            'Delivery stopped. Discarding the local ciphertext is irreversible and does not change platform records.',
                          )}
                        </p>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => act({ action: 'discardHeld', id: r.id, receipt: r.receipt })}
                        >
                          {t('核验身份并永久丢弃', 'Authenticate and discard permanently')}
                        </button>
                      </details>
                    )}
                  </div>
                ))}
            </section>
          )}
        </>
      )}
    </div>
  )
}
