import { PrivateCA, pairProblem } from './PrivateCA.tsx'
import { useCallback, useEffect, useRef, useState } from 'react'

type Target = { baseUrl: string; workspace: string; deviceId: string }
type Entry = Target & { alias: string; purpose: string; ownerId: string; validUntil: string | null }
type Request = Target &
  ({ action: 'connect'; alias: string; purpose: string; pairCode: string } | { action: 'rotate' | 'disconnect' })
type Props = { server?: string | undefined; zh: boolean; call: (input: unknown) => Promise<unknown> }
export function Connections({ zh, call, server }: Props) {
  const t = (cn: string, en: string) => (zh ? cn : en)
  const [paired, setPaired] = useState(false)
  const [rows, setRows] = useState<Entry[]>([])
  const [pending, setPending] = useState<Request[]>([])
  const [count, setCount] = useState(1)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const api = useRef(call)
  useEffect(() => {
    api.current = call
  }, [call])
  const refresh = useCallback(async () => {
    setBusy(true)
    setError('')
    try {
      const data = (await api.current({ action: 'connections' })) as { connections: Entry[] }
      setRows(data.connections)
    } catch {
      setError(zh ? '无法读取连接' : 'Cannot load connections')
    } finally {
      setBusy(false)
    }
  }, [zh])
  useEffect(() => {
    void refresh()
  }, [refresh])
  const label = {
    connect: t('配对', 'Pair'),
    rotate: t('轮换凭证', 'Rotate credential'),
    disconnect: t('断开', 'Disconnect'),
  }
  async function confirm() {
    setBusy(true)
    setError('')
    setNotice('')
    let reason = ''
    const failed: Request[] = []
    for (const req of pending) {
      try {
        const result = (await call({ ...req, confirmed: true })) as {
          connections: Entry[]
          problem?: string
          revocationConfirmed?: boolean
        }
        if (result.problem) {
          reason = pairProblem(result.problem, zh)
          failed.push(req)
          continue
        }
        if (req.action === 'connect') setPaired(true)
        setRows(result.connections)
        if (result.revocationConfirmed === false)
          setNotice(
            t(
              '本机已断开。平台撤销未确认，请在平台手动撤销。',
              'Disconnected locally. Revoke on the platform. Remote revocation was not confirmed.',
            ),
          )
      } catch {
        failed.push(req)
      }
    }
    setPending(failed)
    setBusy(false)
    if (failed.length)
      setError(
        reason ||
          t(
            '下列连接失败。检查服务、钥匙串和配对码，重试或取消后重新填写。',
            'These requests failed. Check service, Keychain and code. Retry or cancel to edit.',
          ),
      )
    else {
      setCount(1)
      setNotice((current) => current || t('连接已更新', 'Connections updated'))
    }
  }
  const fields = {
    workspace: t('空间 ID', 'Workspace ID'),
    deviceId: t('设备 ID', 'Device ID'),
    alias: t('本机别名', 'Local alias'),
    pairCode: t('一次性配对码', 'One-time code'),
  }
  return (
    <>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {pending.length ? (
        <section>
          <h2>{t('确认操作', 'Review changes')}</h2>
          {pending.map((r) => (
            <p key={`${r.workspace}-${r.deviceId}`}>
              <strong>
                {label[r.action]} · {r.baseUrl}
              </strong>
              <br />
              {fields.workspace} · {r.workspace}
              <br />
              {fields.deviceId} · {r.deviceId}
              {r.action === 'connect' && (
                <>
                  <br />
                  {r.alias} · {r.purpose}
                </>
              )}
            </p>
          ))}
          <p>
            {pending[0]?.action === 'disconnect'
              ? t(
                  '移除本机凭证并尝试注销平台凭证。保留仓库和成果。',
                  'Remove local credentials and try to invalidate them remotely. Keep repositories and results.',
                )
              : t(
                  '凭证保存在钥匙串。配对不授予账号、目录或后台执行权限。',
                  'Credentials stay in Keychain. Pairing grants no account, directory or background access.',
                )}
          </p>
          <div className="rd-actions">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setPending([])
                setError('')
              }}
            >
              {t('取消', 'Cancel')}
            </button>
            <button type="button" className="rd-primary" disabled={busy} onClick={confirm}>
              {t('确认', 'Confirm')}
            </button>
          </div>
        </section>
      ) : (
        <>
          <BrowserPair
            server={server}
            zh={zh}
            call={call}
            connected={async () => {
              setPaired(true)
              await refresh()
            }}
          />
          <section>
            <div className="rd-line">
              <h2>{t('服务与空间', 'Services and spaces')}</h2>
              <button type="button" disabled={busy} onClick={refresh}>
                {t('刷新', 'Refresh')}
              </button>
            </div>
            {!rows.length && !busy && !error && <p>{t('尚未配对空间', 'No spaces paired')}</p>}
            {rows.map((r, i) => (
              <div key={`${r.baseUrl}/${r.workspace}`}>
                {rows[i - 1]?.baseUrl !== r.baseUrl && <h3>{r.baseUrl}</h3>}
                <strong>
                  {r.alias} · {r.purpose}
                </strong>
                <p>
                  {fields.workspace} · {r.workspace}
                  <br />
                  {fields.deviceId} · {r.deviceId}
                  <br />
                  {t('所有者', 'Owner')} · {r.ownerId}
                  <br />
                  {!r.validUntil
                    ? t('凭证不可用', 'Credential unavailable')
                    : Date.parse(r.validUntil) <= Date.now()
                      ? t('已过期，请重新配对', 'Expired. Pair again.')
                      : `${t('凭证到期', 'Credential expires')} · ${new Date(r.validUntil).toLocaleString()}`}
                </p>
                {r.purpose === 'personal' && (
                  <Personal
                    key={`${r.deviceId}-${r.validUntil}-${paired}`}
                    entry={r}
                    zh={zh}
                    call={call}
                    paired={paired}
                  />
                )}
                <div className="rd-actions">
                  {(['rotate', 'disconnect'] as const).map((action) => (
                    <button
                      type="button"
                      key={action}
                      disabled={busy}
                      onClick={() =>
                        setPending([{ action, baseUrl: r.baseUrl, workspace: r.workspace, deviceId: r.deviceId }])
                      }
                    >
                      {label[action]}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </section>
          <section>
            <details>
              <summary>{t('使用配对码', 'Pair with a code')}</summary>
              <p>
                {t(
                  '在平台为每个空间单独签发配对码。重配同一设备保留原别名。',
                  'Issue a code for each space on the platform. Pairing the same device again keeps its alias.',
                )}
              </p>
              <form
                autoComplete="off"
                onSubmit={(e) => {
                  e.preventDefault()
                  const data = new FormData(e.currentTarget)
                  const get = (name: string) => String(data.get(name)).trim()
                  setNotice('')
                  setError('')
                  const batch: Request[] = Array.from({ length: count }, (_, i) => ({
                    action: 'connect',
                    baseUrl: get('baseUrl'),
                    workspace: get('workspace' + i),
                    deviceId: get('deviceId' + i),
                    alias: get('alias' + i),
                    purpose: get('purpose' + i),
                    pairCode: get('pairCode' + i),
                  }))
                  if (new Set(batch.map((row) => row.workspace.toLowerCase())).size !== batch.length) {
                    setError(t('请勿重复添加同一空间', 'Enter each space only once'))
                    return
                  }
                  setPending(batch)
                }}
              >
                <label>
                  {t('服务地址', 'Service URL')}{' '}
                  <input
                    required
                    type="url"
                    name="baseUrl"
                    defaultValue={server}
                    placeholder="https://koi.example.org"
                  />
                </label>
                {Array.from({ length: count }, (_, i) => (
                  <fieldset key={String(i)} style={{ border: '1px solid var(--border)', marginBlock: 12, minWidth: 0 }}>
                    <legend>
                      {t('空间', 'Space')} {i + 1}
                    </legend>
                    {Object.entries(fields).map(([field, text]) => (
                      <label key={field} className="rd-line" style={{ marginBlock: 6 }}>
                        {text}
                        <input
                          required
                          name={field + i}
                          type={field === 'pairCode' ? 'password' : 'text'}
                          autoComplete={field === 'pairCode' ? 'one-time-code' : 'off'}
                          maxLength={128}
                          style={{ width: 'min(100%, 22rem)', padding: 6 }}
                        />
                      </label>
                    ))}
                    <label className="rd-line">
                      {t('用途', 'Purpose')}
                      <select name={'purpose' + i}>
                        <option value="personal">{t('个人', 'Personal')}</option>
                        <option value="shared">{t('共享', 'Shared')}</option>
                      </select>
                    </label>
                  </fieldset>
                ))}
                <div className="rd-actions">
                  <button type="button" onClick={() => setCount(count + 1)}>
                    {t('添加空间', 'Add space')}
                  </button>
                  {count > 1 && (
                    <button type="button" onClick={() => setCount(count - 1)}>
                      {t('移除末项', 'Remove last')}
                    </button>
                  )}
                  <button disabled={busy} className="rd-primary" type="submit">
                    {t('核对配对', 'Review pairing')}
                  </button>
                </div>
              </form>
            </details>
          </section>
        </>
      )}
    </>
  )
}

type Challenge = { id: string; baseUrl: string; challenge: string; expires: number }
type Review = Target & {
  ownerId: string
  ownerName: string
  workspaceName: string
  alias: string
  purpose: string
  expires: number
}
function BrowserPair({ zh, call, connected, server }: Props & { connected: () => Promise<void> }) {
  const t = (cn: string, en: string) => (zh ? cn : en)
  const [url, setUrl] = useState(server ?? '')
  const [session, setSession] = useState<Challenge & { review?: Review }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!session) return
    const timer = setTimeout(() => {
      setSession(undefined)
      setError(zh ? '配对已过期，请重新开始。' : 'Pairing expired. Start again.')
    }, session.expires - Date.now())
    return () => clearTimeout(timer)
  }, [session, zh])
  async function submit(data: FormData) {
    setBusy(true)
    setError('')
    async function send(input: unknown) {
      const result = (await call(input)) as { problem?: string }
      if (result.problem) {
        setError(pairProblem(result.problem, zh))
        if (session?.review || result.problem === 'expired') setSession(undefined)
        return null
      }
      return result
    }
    try {
      if (!session) {
        const next = await send({ action: 'browserStart', baseUrl: url.trim() })
        if (next) setSession(next as Challenge)
      } else if (!session.review) {
        const [workspace, deviceId] = String(data.get('reference')).trim().split('/')
        const review = (await send({ action: 'browserReview', id: session.id, workspace, deviceId })) as Review | null
        if (!review) return
        setSession({ ...session, expires: review.expires, review })
      } else {
        if (!(await send({ action: 'browserConfirm', id: session.id, confirmed: true }))) return
        setSession(undefined)
        await connected()
      }
    } catch {
      if (session?.review) setSession(undefined)
      setError(
        t(
          '配对失败。检查服务地址、配对引用和有效期后重试。',
          'Pairing failed. Check the service address, reference and expiry before retrying.',
        ),
      )
    } finally {
      setBusy(false)
    }
  }
  const r = session?.review
  return (
    <section>
      <h2>{t('浏览器配对', 'Browser pairing')}</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!busy) void submit(new FormData(e.currentTarget))
        }}
      >
        {!session ? (
          <label className="rd-line">
            {t('服务地址', 'Service URL')}
            <input
              name="url"
              value={url}
              disabled={busy}
              onChange={(e) => setUrl(e.target.value)}
              type="url"
              required
              placeholder="https://…"
            />
          </label>
        ) : (
          <>
            <p>
              <strong>{session.baseUrl}</strong> · {t('有效期至', 'Expires')}{' '}
              {new Date(session.expires).toLocaleTimeString()}
            </p>
            {r ? (
              <>
                <p>
                  {r.workspaceName} · {r.workspace}
                  <br />
                  {r.ownerName} · {r.ownerId}
                  <br />
                  {r.alias} · {r.purpose} · {r.deviceId}
                </p>
                <p>
                  {t(
                    '核对服务、空间、所有者与设备。公开别名、系统架构、版本、在线状态和获准容量。不授予账号、目录或后台执行权。',
                    'Check service, space, owner and device. Shares alias, architecture, version, presence and approved capacity. Grants no account, directory or background access.',
                  )}
                </p>
              </>
            ) : (
              <>
                <p>
                  {t(
                    '在浏览器登录上方服务，选择「连接新 Runner」→「通过浏览器配对桌面端」。复制此验证值，批准后粘贴配对引用。',
                    'Sign in to the service above in your browser. Choose Connect a new Runner → Pair desktop through this browser. Copy this challenge, approve, then paste the reference below.',
                  )}
                </p>
                <input
                  readOnly
                  aria-label={t('验证值', 'Challenge')}
                  value={session.challenge}
                  onFocus={(e) => e.target.select()}
                  style={{ width: '100%' }}
                />
                <label className="rd-line">
                  {t('配对引用', 'Pairing reference')}
                  <input required name="reference" pattern="[0-9a-fA-F\-]{36}/[0-9a-fA-F\-]{36}" autoComplete="off" />
                </label>
              </>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="rd-actions">
          {session && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setSession(undefined)
                setError('')
                void call({ action: 'browserCancel', id: session.id }).catch(() =>
                  setError(t('平台未确认取消，请在网页撤销。', 'Cancellation not acknowledged. Revoke on the web.')),
                )
              }}
            >
              {t('取消', 'Cancel')}
            </button>
          )}
          <button
            key={r ? 'confirm' : session ? 'review' : 'start'}
            type="submit"
            disabled={busy}
            className="rd-primary"
          >
            {r
              ? t('确认连接', 'Confirm connection')
              : session
                ? t('核对配对', 'Review pairing')
                : t('开始浏览器配对', 'Start browser pairing')}
          </button>
        </div>
      </form>
      {!session && <PrivateCA key={url} url={url.trim()} call={call} zh={zh} onSaved={() => setError('')} />}
    </section>
  )
}

type PersonalState = {
  ready: boolean
  options: { tool: string; label: string; limit: number }[]
  active?: { id: string; tool: string; account: string; work: boolean; background: boolean }
}
function Personal({ entry, zh, call, paired }: Props & { entry: Entry; paired: boolean }) {
  const t = (cn: string, en: string) => (zh ? cn : en)
  const [state, setState] = useState<PersonalState>()
  const [tool, select] = useState('')
  const [work, setWork] = useState(false)
  const [background, setBackground] = useState(false)
  const [limit, setLimit] = useState(1)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const { baseUrl, workspace, deviceId } = entry
  async function send(change?: unknown) {
    setBusy(true)
    setError(false)
    try {
      setState((await call({ action: 'personal', baseUrl, workspace, deviceId, change })) as PersonalState)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  const active = state?.active
  const option = state?.options.find((o) => o.tool === tool)
  const cap = option?.limit || limit
  return (
    <details
      open={paired}
      onToggle={(e) => {
        if (e.currentTarget.open && !state && !busy) void send()
      }}
    >
      <summary>{t('个人可信设备（可选）', 'Trusted personal device (optional)')}</summary>
      {error && <p role="alert">{t('未确认更改，请刷新后重试。', 'Change not confirmed. Refresh and retry.')}</p>}
      <fieldset disabled={busy}>
        <p>
          {t(
            '仅限此空间中你今后新建的 Agent，使用选定账号和默认模型。允许对话、隔离读写、命令和联网，可能产生费用。持续至撤销，不含仓库。',
            'Only future Agents you create here, using the selected account and default model. Allows chat, isolated files, commands and network until revoked. Charges may apply. No repositories.',
          )}
        </p>
        {active ? (
          <>
            <p>
              {t('已开启', 'Enabled')} ·{' '}
              {state?.options.find((o) => o.tool === active.tool)?.label ??
                t('环境已变化，需重新授权', 'Environment changed. Authorize again.')}{' '}
              · {active.work ? t('工作项', 'Work') : t('仅对话', 'Chat only')}{' '}
              {active.background && t('含后台', 'including background')}
            </p>
            {active.background && (
              <p>{t('撤销不会重置共享账号的每日额度。', 'Revoking does not reset the shared account limit.')}</p>
            )}
            <button type="button" onClick={() => send({ type: 'revoke', id: active.id })}>
              {t('撤销并停止继承授权的 Agent', 'Revoke and stop inherited Agents')}
            </button>
          </>
        ) : state?.ready && state.options.length ? (
          <>
            <label>
              {t('工具与账号', 'Tool and account')}
              <select style={{ maxWidth: '100%' }} value={tool} onChange={(e) => select(e.target.value)}>
                <option value="">{t('请选择', 'Choose')}</option>
                {state.options.map((o) => (
                  <option key={o.tool} value={o.tool}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <p>
              <label>
                <input
                  type="checkbox"
                  checked={work}
                  onChange={(e) => {
                    setWork(e.target.checked)
                    setBackground(false)
                  }}
                />
                {t(
                  '允许本空间所有已获平台授权的项目工作项（含未来项目）',
                  'Work in all platform-authorized projects here, including future projects',
                )}
              </label>
            </p>
            {work && (
              <label>
                <input type="checkbox" checked={background} onChange={(e) => setBackground(e.target.checked)} />
                {t('允许后台执行', 'Allow background runs')}
              </label>
            )}
            {background && (
              <label>
                {t('共享账号额度（次/天）', 'Shared account starts per day')}
                <input
                  type="number"
                  min={1}
                  max={10000}
                  disabled={!!option?.limit}
                  value={cap}
                  onChange={(e) => setLimit(Number(e.target.value))}
                />
              </label>
            )}
            <p>
              <button
                className="rd-primary"
                type="button"
                disabled={!option || (background && (!Number.isInteger(cap) || cap < 1 || cap > 10000))}
                onClick={() => send({ type: 'enable', tool, work, background, limit: background ? cap : 0 })}
              >
                {t('验证身份并开启', 'Authenticate and enable')}
              </button>
            </p>
          </>
        ) : (
          <p>{t('请检查工具、账号和隔离环境，就绪后刷新。', 'Check tools, accounts and isolation, then refresh.')}</p>
        )}
        <button type="button" onClick={() => send()}>
          {t('刷新授权状态', 'Refresh trust status')}
        </button>
      </fieldset>
    </details>
  )
}
