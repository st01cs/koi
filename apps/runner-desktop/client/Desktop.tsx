import { useCallback, useEffect, useRef, useState } from 'react'
import { product } from '../../../packages/contracts/index.ts'
import './desktop.css'

import type { Command, Snapshot } from '../../../packages/runner-contracts/index.ts'

type Props = { panel: boolean; request: (command: string) => Promise<Snapshot>; openWindow: () => void }

const pages = {
  overview: ['概览', 'Overview'],
  pending: ['待处理事项', 'Needs attention'],
  running: ['正在执行', 'Running'],
  history: ['执行历史', 'History'],
  tools: ['工具与账号', 'Tools and accounts'],
  workspace: ['工作环境', 'Work environments'],
  storage: ['存储管理', 'Storage'],
  spaces: ['服务与空间', 'Services and spaces'],
  agents: ['Agents', 'Agents'],
  permissions: ['授权中心', 'Authorizations'],
  resources: ['资源与策略', 'Resources and policies'],
  logs: ['日志与诊断', 'Logs and diagnostics'],
  settings: ['设置', 'Settings'],
} as const
type Page = keyof typeof pages
const destinations = Object.keys(pages) as Page[]

function usePreference(key: string, fallback: string) {
  const [value, setValue] = useState(() => localStorage.getItem(key) ?? fallback)
  useEffect(() => {
    function sync(e: StorageEvent) {
      if (e.key === key) setValue(e.newValue ?? fallback)
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [key, fallback])
  return [
    value,
    (next: string) => {
      localStorage.setItem(key, next)
      setValue(next)
    },
  ] as const
}

function useService(request: Props['request']) {
  const [status, setStatus] = useState<Snapshot>()
  const [tools, setTools] = useState<Snapshot['tools']>()
  const [failed, setFailed] = useState<Command>()
  const [busy, setBusy] = useState<Command>()
  const pending = useRef(false)
  async function run(command: Command) {
    if (pending.current) return
    pending.current = true
    setBusy(command)
    try {
      const result = await request(command)
      if (command === 'tools' && !result.tools) throw new Error('Missing tool list')
      setStatus(result)
      if (command === 'tools') setTools(result.tools)
      else if (result.pid !== status?.pid) setTools(undefined)
      setFailed(undefined)
    } catch {
      setFailed(command)
      if (command === 'recover') return
      if (command === 'tools') setTools(undefined)
      else {
        setStatus(undefined)
        setTools(undefined)
      }
    } finally {
      pending.current = false
      setBusy(undefined)
    }
  }
  const refresh = useRef(run)
  useEffect(() => {
    refresh.current = run
  })
  useEffect(() => {
    const check = () => void refresh.current('status')
    check()
    window.addEventListener('focus', check)
    return () => window.removeEventListener('focus', check)
  }, [])
  return { status, tools, failed, busy, run }
}

export function Desktop({ panel, request, openWindow }: Props) {
  const [language, setLanguage] = usePreference(
    'runner.desktop.language',
    navigator.language.startsWith('zh') ? 'zh' : 'en',
  )
  const [theme, setTheme] = usePreference('runner.desktop.theme', 'system')
  const zh = language === 'zh'
  const t = (cn: string, en: string) => (zh ? cn : en)
  const [page, setPage] = useState<Page>('overview')
  const [collapsed, collapse] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const { status, tools, busy, failed, run } = useService(request)
  const go = useCallback((next: Page) => {
    setPage(next)
    heading.current?.focus()
  }, [])
  useEffect(() => {
    function keyboard(e: KeyboardEvent) {
      if (e.key === 'Escape' && !panel && e.target instanceof HTMLElement && e.target.tagName !== 'SELECT')
        go('overview')
      if (!panel && (e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault()
        go('settings')
      }
    }
    window.addEventListener('keydown', keyboard)
    return () => window.removeEventListener('keydown', keyboard)
  }, [go, panel])
  const preferences = (
    <div className="rd-actions">
      <select aria-label={t('语言', 'Language')} value={language} onChange={(e) => setLanguage(e.target.value)}>
        <option value="zh">简体中文</option>
        <option value="en">English</option>
      </select>
      <select aria-label={t('主题', 'Theme')} value={theme} onChange={(e) => setTheme(e.target.value)}>
        <option value="system">{t('跟随系统', 'System')}</option>
        <option value="light">{t('浅色', 'Light')}</option>
        <option value="dark">{t('深色', 'Dark')}</option>
      </select>
    </div>
  )
  const service = (
    <section>
      <div className="rd-line">
        <strong>{t('本机服务', 'Local service')}</strong>
        <code>{status && `PID ${status.pid}`}</code>
      </div>
      <h2 role="status" data-state={!status ? 'unknown' : status.paused ? 'paused' : 'ready'}>
        {!status
          ? failed
            ? t('状态未知', 'Status unknown')
            : t('正在连接…', 'Connecting…')
          : status.mode === 'stopped'
            ? t('已急停，普通恢复无效', 'Emergency stopped. Resume blocked.')
            : status.paused
              ? t('已暂停接单', 'Intake paused')
              : t('预览服务在线，未启用真实执行', 'Preview online, execution disabled')}
      </h2>
      <div className="rd-actions">
        {status && status.mode !== 'stopped' && (
          <button
            type="button"
            className="rd-primary"
            disabled={!!busy}
            onClick={() => run(status.paused ? 'resume' : 'pause')}
          >
            {status.paused ? t('恢复接单', 'Resume intake') : t('暂停接单', 'Pause intake')}
          </button>
        )}
        {status &&
          (status.mode === 'stopped' ? (
            <button type="button" disabled={!!busy} onClick={() => run('recover')}>
              {t('验证身份并解除急停', 'Authenticate to recover')}
            </button>
          ) : (
            <button type="button" disabled={!!busy} onClick={() => run('emergency-stop')}>
              {t('紧急停止', 'Emergency stop')}
            </button>
          ))}
        <button type="button" disabled={!!busy} onClick={() => run('status')}>
          {busy
            ? t('请求中…', 'Working…')
            : status
              ? t('刷新状态', 'Refresh status')
              : t('重试连接', 'Retry connection')}
        </button>
      </div>
    </section>
  )
  const discovery = (
    <section>
      <div className="rd-line">
        <strong>{t('本机工具', 'Local tools')}</strong>
        <button type="button" disabled={!!busy} onClick={() => run('tools')}>
          {tools ? t('重新检测', 'Scan again') : t('检测工具', 'Scan tools')}
        </button>
      </div>
      {tools &&
        (tools.length === 0 ? (
          <p>{t('未检测到工具', 'No tools detected')}</p>
        ) : panel ? (
          <p>{tools.map((tool) => tool.name).join(' · ')}</p>
        ) : (
          tools.map((tool) => (
            <details key={tool.path}>
              <summary>{tool.name}</summary>
              <p>
                {t('路径', 'Path')} <code>{tool.path}</code>
              </p>
              <p>
                {t('指纹', 'Fingerprint')} <code>{tool.fingerprint}</code>
              </p>
            </details>
          ))
        ))}
    </section>
  )
  const home = (
    <>
      {service}
      {discovery}
      <p>
        {t(
          '预览环境独立于已安装的 Runner。暂停与恢复仅影响预览。',
          'Pause and resume affect only the preview, not your installed Runner.',
        )}
      </p>
    </>
  )
  return (
    <div className="rd" data-panel={panel} data-theme={theme} lang={language}>
      <header>
        <strong>{product.name} Runner</strong>
        {panel ? (
          <button type="button" onClick={openWindow}>
            {t('打开管理窗口', 'Open window')} ↗
          </button>
        ) : (
          <button type="button" aria-expanded={!collapsed} onClick={() => collapse(!collapsed)}>
            {collapsed ? t('展开导航', 'Show navigation') : t('收起导航', 'Hide navigation')}
          </button>
        )}
      </header>
      <div className="rd-layout">
        {!panel && !collapsed && (
          <nav aria-label={t('导航', 'Navigation')}>
            {destinations.map((id, i) => (
              <button
                type="button"
                key={id}
                aria-current={page === id ? 'page' : undefined}
                onClick={() => go(id)}
                onKeyDown={(e) => {
                  const index = { ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: destinations.length - 1 }[e.key]
                  if (index !== undefined) {
                    e.preventDefault()
                    e.currentTarget.parentElement
                      ?.querySelectorAll('button')
                      [(index + destinations.length) % destinations.length]?.focus()
                  }
                }}
              >
                {pages[id][zh ? 0 : 1]}
              </button>
            ))}
          </nav>
        )}
        <main>
          {!panel && (
            <h1 ref={heading} tabIndex={-1}>
              {pages[page][zh ? 0 : 1]}
            </h1>
          )}
          {failed && (
            <p role="alert">
              {failed === 'recover'
                ? t('未确认解除急停，请刷新状态。', 'Recovery not confirmed. Refresh status.')
                : failed === 'tools'
                  ? t('无法检测工具，请重试。', 'Tool scan failed. Try again.')
                  : t(
                      '无法确认服务状态。请检查本机服务并重试连接。',
                      'Could not confirm status. Check the local service and retry the connection.',
                    )}
            </p>
          )}
          {panel || page === 'overview' ? (
            home
          ) : page === 'tools' ? (
            discovery
          ) : page === 'settings' ? (
            preferences
          ) : page === 'spaces' ? (
            <>
              {service}
              {status?.spaces?.length === 0 && <p>{t('尚未配对空间', 'No spaces paired')}</p>}
              {status?.spaces?.map((space) => (
                <p key={space.alias}>
                  {space.alias} · {space.purpose}
                </p>
              ))}
            </>
          ) : page === 'logs' || page === 'resources' ? (
            <section>
              <div className="rd-actions">
                <button type="button" disabled={!!busy} onClick={() => run('doctor')}>
                  {t('读取诊断', 'Read diagnostics')}
                </button>
                <button type="button" disabled={!!busy} onClick={() => run('logs')}>
                  {t('本次启动日志', 'Session log')}
                </button>
              </div>
              {status?.diagnostics && (
                <dl>
                  {Object.entries(status.diagnostics).map(([key, value]) => (
                    <div key={key}>
                      <dt>{key}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {status?.events?.map((event) => (
                <p key={event.at}>
                  {event.at} · {event.action}
                </p>
              ))}
            </section>
          ) : page === 'pending' || page === 'permissions' ? (
            <section>
              {service}
              <p>
                {t('待授权', 'Pending approvals')} · {status?.pending ?? '?'}
              </p>
            </section>
          ) : page === 'history' || page === 'running' ? (
            <section>
              {service}
              {status?.history && (
                <p>
                  {t('本机记录', 'Local records')} ·{' '}
                  {status.history.filter((row) => page === 'history' || row.state === 'active').length}
                </p>
              )}
              {status?.history
                ?.filter((row) => page === 'history' || row.state === 'active')
                .map((row) => (
                  <p key={row.id}>
                    {new Date(row.started).toLocaleString(language)} · {row.id.slice(-8)} · {row.state}
                  </p>
                ))}
            </section>
          ) : (
            <p>{t('桌面预览尚未接入此功能。', 'This feature is not connected in the desktop preview.')}</p>
          )}
          {panel
            ? preferences
            : page !== 'overview' && (
                <button type="button" onClick={() => go('overview')}>
                  {t('返回概览', 'Back to overview')} <kbd>Esc</kbd>
                </button>
              )}
        </main>
      </div>
    </div>
  )
}
