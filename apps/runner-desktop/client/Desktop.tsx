import {
  Activity,
  ArrowUpRight,
  Bot,
  Eye,
  EyeOff,
  FolderKanban,
  Gauge,
  HardDrive,
  History,
  Inbox,
  LayoutDashboard,
  type LucideIcon,
  Network,
  NotebookText,
  PanelLeft,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Wrench,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { product } from '../../../packages/contracts/index.ts'
import './desktop.css'

import { type Command, navigation, offlineReport, type Snapshot } from '../../../packages/runner-contracts/index.ts'
import { Connections } from './Connections.tsx'
import { Distribution } from './Distribution.tsx'
import { Resources } from './Resources.tsx'
import { Runtime } from './Runtime.tsx'
import { Setup } from './Setup.tsx'
import { ToolManager } from './ToolManager.tsx'
import { Workspaces } from './Workspaces.tsx'

type Props = {
  pick?: ((directory: boolean) => Promise<string | null>) | undefined
  offline?: () => Promise<unknown>
  version: string
  panel: boolean
  request: (command: string, input?: unknown) => Promise<Snapshot>
  openWindow: () => void
}

type AuditAction = NonNullable<Snapshot['events']>[number]['action']
function auditModule(action: AuditAction) {
  if (['pair', 'connect', 'disconnect', 'rotate'].includes(action)) return 'connections'
  if (['workspace', 'handoff', 'cleanup', 'export', 'clone', 'register'].includes(action)) return 'workspace'
  if (['resources', 'limit', 'schedule', 'focus', 'mute', 'quiet'].includes(action)) return 'resources'
  if (
    ['runtime', 'approve', 'deny', 'revoke', 'cancel', 'addAccount', 'deleteAccount', 'discardHeld', 'tools'].includes(
      action,
    )
  )
    return 'runtime'
  if (action === 'distribution') return 'distribution'
  return 'service'
}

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
const pageIcons: Record<Page, LucideIcon> = {
  overview: LayoutDashboard,
  pending: Inbox,
  running: Activity,
  history: History,
  tools: Wrench,
  workspace: FolderKanban,
  storage: HardDrive,
  spaces: Network,
  agents: Bot,
  permissions: ShieldCheck,
  resources: Gauge,
  logs: NotebookText,
  settings: Settings2,
}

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
    const events = ['focus', 'runner-refresh', 'runner-wake']
    for (const name of events) window.addEventListener(name, check)
    return () => {
      for (const name of events) window.removeEventListener(name, check)
    }
  }, [])
  return { status, tools, failed, busy, run }
}

function Recovery({ read, zh }: { read: () => Promise<unknown>; zh: boolean }) {
  const [report, setReport] = useState('')
  const [failure, fail] = useState(false)
  async function load() {
    setReport('')
    fail(false)
    try {
      setReport(JSON.stringify(offlineReport.parse(await read()), null, 2))
    } catch {
      fail(true)
    }
  }
  return (
    <section>
      <p>
        {zh
          ? '实时状态未知。只读检查本机索引，null 表示不可用。可在菜单栏选择启动服务。'
          : 'Live state unknown. Read-only local counts. Null means unavailable. Use Start service in the menu bar.'}
      </p>
      <button type="button" onClick={load}>
        {zh ? '离线检查' : 'Inspect offline'}
      </button>
      {failure && <p role="alert">{zh ? '离线检查不可用' : 'Offline check unavailable'}</p>}
      {report && (
        <>
          <pre>{report}</pre>
          <a download="koi-offline.json" href={`data:application/json;charset=utf-8,${encodeURIComponent(report)}`}>
            {zh ? '确认导出离线诊断' : 'Export offline report'}
          </a>
        </>
      )}
    </section>
  )
}
export function Desktop({ version, pick, panel, request, openWindow, offline }: Props) {
  const [language, setLanguage] = usePreference(
    'runner.desktop.language',
    navigator.language.startsWith('zh') ? 'zh' : 'en',
  )
  const [theme, setTheme] = usePreference('runner.desktop.theme', 'system')
  const [privacy, changePrivacy] = usePreference('runner.desktop.privacy', 'off')
  const hidden = privacy === 'on'
  const zh = language === 'zh'
  const t = (cn: string, en: string) => (zh ? cn : en)
  const [page, setPage] = useState<Page>(() => {
    const target = (window as Window & { runnerPage?: Page }).runnerPage
    return target && destinations.includes(target) ? target : 'overview'
  })
  const [hint, setHint] = useState<ReturnType<typeof navigation.parse>>()
  const [activation, activate] = useState(0)
  useEffect(() => {
    setHint(undefined)
    if (panel || (page !== 'spaces' && page !== 'history')) return
    let live = true
    request('navigate', { page, activation })
      .then((result) => {
        const target = navigation.safeParse(result.data)
        if (live && target.success && target.data.page === page) setHint(target.data)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [request, page, panel, activation])
  const api = useMemo(() => {
    const call = (command: Command) => async (input: unknown) => {
      const result = await request(command, input)
      if (result.data === undefined) throw Error('Missing result')
      return result.data
    }
    return {
      runtime: call('runtime'),
      workspace: call('workspace'),
      distribution: call('distribution'),
      resources: call('resources'),
      pair: call('pair'),
      lifecycle: call('lifecycle'),
    }
  }, [request])
  const [collapsed, collapse] = useState(false)
  const [filter, search] = useState('')
  const [from, setFrom] = useState('')
  const [through, setThrough] = useState('')
  const [moduleFilter, setModuleFilter] = useState('')
  const invalidRange = from && through && from > through
  const [failedOnly, onlyFailures] = useState(false)
  const { status, tools, busy, failed, run } = useService(request)
  const events = status?.events?.filter(
    (e) =>
      (!from || e.at.slice(0, 10) >= from) &&
      (!through || e.at.slice(0, 10) <= through) &&
      (!moduleFilter || auditModule(e.action) === moduleFilter) &&
      (!failedOnly || e.outcome === 'failed') &&
      Object.values(e).join(' ').toLowerCase().includes(filter.toLowerCase()),
  )
  const bundle = JSON.stringify(
    {
      format: 1,
      service: {
        mode: status?.mode,
        pending: status?.pending,
        deliveries: status?.deliveries,
      },
      check: status?.diagnostics,
      events: events?.map(({ id, at, source, action, outcome }) => ({ id, at, source, action, outcome })),
    },
    null,
    2,
  )
  const heading = useRef<HTMLHeadingElement>(null)
  const go = useCallback((next: Page) => {
    setPage(next)
    heading.current?.focus()
  }, [])
  useEffect(() => {
    function navigate(event: Event) {
      const target = (event as CustomEvent<Page>).detail
      if (!panel && destinations.includes(target)) {
        activate((n) => n + 1)
        go(target)
      }
    }
    window.addEventListener('runner-page', navigate)
    function keyboard(e: KeyboardEvent) {
      if (e.key === 'Escape' && !panel && e.target instanceof HTMLElement && e.target.tagName !== 'SELECT')
        go('overview')
      if (!panel && (e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault()
        go('settings')
      }
    }
    window.addEventListener('keydown', keyboard)
    return () => {
      window.removeEventListener('keydown', keyboard)
      window.removeEventListener('runner-page', navigate)
    }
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
  const privacyLabel = hidden ? t('退出隐私模式', 'Exit privacy mode') : t('隐私模式', 'Privacy mode')
  const refreshLabel = busy
    ? t('请求中…', 'Working…')
    : status
      ? t('刷新状态', 'Refresh status')
      : t('重试连接', 'Retry connection')
  const service = (
    <section>
      <div className="rd-line">
        <strong>{t('本机服务', 'Local service')}</strong>
        <code>{status && `PID ${status.pid}`}</code>
      </div>
      <h2
        role="status"
        data-state={!status ? 'unknown' : status.mode === 'stopped' ? 'stopped' : status.paused ? 'paused' : 'ready'}
      >
        {!status
          ? failed
            ? t('状态未知', 'Status unknown')
            : t('正在连接…', 'Connecting…')
          : status.mode === 'stopped'
            ? t('已急停，普通恢复无效', 'Emergency stopped. Resume blocked.')
            : status.lifecycle?.blocked
              ? t('已阻止重复启动', 'Repeated starts blocked')
              : status.lifecycle?.draining
                ? t('等待运行任务结束', 'Draining active work')
                : status.paused
                  ? t('已暂停接单', 'Intake paused')
                  : status.lifecycle?.accepting
                    ? t('服务在线，按授权接单', 'Online · approved work only')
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
            <button className="rd-danger" type="button" disabled={!!busy} onClick={() => run('emergency-stop')}>
              {t('紧急停止', 'Emergency stop')}
            </button>
          ))}
        <button
          className="rd-flat"
          type="button"
          title={refreshLabel}
          aria-label={refreshLabel}
          disabled={!!busy}
          onClick={() => run('status')}
        >
          <RefreshCw size={15} aria-hidden="true" />
          {(!panel || !status) && refreshLabel}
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
  const setup = (
    <Setup
      zh={zh}
      call={api.lifecycle}
      pair={api.pair}
      refresh={() => void run('status')}
      settings={page === 'settings'}
      discovery={discovery}
    />
  )
  const active = status?.history?.filter((row) => row.state === 'active' || row.state === 'unknown') ?? []
  const home = (
    <>
      {service}
      {status?.lifecycle && !panel && (status.lifecycle.step < 6 || status.lifecycle.blocked) && setup}
      {status && (
        <div className="rd-actions rd-counts">
          <button type="button" onClick={() => (panel ? openWindow() : go('pending'))}>
            <Inbox size={16} aria-hidden="true" />
            {t('待授权', 'Approvals')} <b>{status.pending ?? 0}</b>
          </button>
          <button type="button" onClick={() => (panel ? openWindow() : go('running'))}>
            <Activity size={16} aria-hidden="true" />
            {t('查看全部运行', 'All runs')} <b>{active.length}</b>
          </button>
        </div>
      )}
      {!!status?.deliveries && (
        <p role="status">
          {t('待回传', 'Pending delivery')} · {status.deliveries}
        </p>
      )}
      {active.slice(0, 3).map((row) => (
        <p key={row.id}>
          {row.id.slice(-8)} · {row.state === 'unknown' ? t('状态未知', 'Unknown') : t('正在执行', 'Running')}
        </p>
      ))}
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
        <strong className="rd-brand">
          <svg width="32" height="32" viewBox="0 0 128 128" aria-hidden="true">
            <path
              fill="#06377d"
              d="M13 68V18a5 5 0 0 1 5-5h4c12 0 21 9 21 21v3a5 5 0 0 1-1.465 3.535L22 60c-3.5 3.5-6 6.5-9 11.5ZM54 90C59 83 68 78 79 74l34.17 34.17A4 4 0 0 1 110.34 115H95c-10.5 0-19-3-26.5-10.5Z"
            />
            <path
              fill="#0969da"
              fillRule="evenodd"
              d="M13 110V98c0-12 4.5-22 13-30.5L60 33C73 19.8 89 13 108 13c4.5 0 7 2.5 7 7 0 16.8-7 31.4-20.5 40C85 58.2 77.4 52.3 72 43.4c-.85-1.4-2.95-.7-2.6.95C71.2 53.1 76 60.2 83 65c-24.8 10-36.5 23.5-40 45.3-.45 2.8-2.4 4.7-5.3 4.7H18a5 5 0 0 1-5-5Z M101.5 32a5.5 5.5 0 1 0-11 0 5.5 5.5 0 1 0 11 0Z"
            />
          </svg>
          {product.name} Runner
        </strong>
        <button
          className="rd-flat"
          type="button"
          title={privacyLabel}
          aria-label={privacyLabel}
          aria-pressed={hidden}
          onClick={() => changePrivacy(hidden ? 'off' : 'on')}
        >
          {hidden ? <Eye size={16} aria-hidden="true" /> : <EyeOff size={16} aria-hidden="true" />}
          {!panel && privacyLabel}
        </button>
        {panel ? (
          <button type="button" onClick={openWindow}>
            {t('打开管理窗口', 'Open window')} <ArrowUpRight size={15} aria-hidden="true" />
          </button>
        ) : (
          <button className="rd-flat" type="button" aria-expanded={!collapsed} onClick={() => collapse(!collapsed)}>
            <PanelLeft size={16} aria-hidden="true" />
            {collapsed ? t('展开导航', 'Show navigation') : t('收起导航', 'Hide navigation')}
          </button>
        )}
      </header>
      <div className="rd-layout">
        {!hidden && !panel && !collapsed && (
          <div className="rd-rail">
            <nav aria-label={t('导航', 'Navigation')}>
              {destinations.map((id, i) => {
                const Icon = pageIcons[id]
                return (
                  <button
                    type="button"
                    key={id}
                    data-group-start={id === 'tools' || id === 'spaces' || id === 'resources' || undefined}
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
                    <Icon size={16} aria-hidden="true" />
                    {pages[id][zh ? 0 : 1]}
                  </button>
                )
              })}
            </nav>
            <small className="rd-version">{version}</small>
          </div>
        )}
        <main>
          {!panel && (
            <h1 ref={heading} tabIndex={-1}>
              {pages[page][zh ? 0 : 1]}
            </h1>
          )}
          {status && status.buildId !== version && (
            <p role="status">
              {t(
                `界面版本 ${version} 与本机服务版本 ${status.buildId ?? '未知'} 不一致。请等待任务结束，退出界面并停止服务，再打开新版应用。`,
                `App ${version} and local service ${status.buildId ?? 'unknown'} do not match. Wait for jobs to finish, quit the app and stop the service, then open the new app.`,
              )}
            </p>
          )}
          {failed && !status && !panel && !hidden && offline && <Recovery read={offline} zh={zh} />}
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
          {hidden ? (
            <>
              {service}
              <p>
                {t('已隐藏业务信息。正在执行', 'Business details hidden. Active')} · {active.length} ·{' '}
                {t('待授权', 'Approvals')} · {status?.pending ?? 0} · {t('待回传', 'Pending delivery')} ·{' '}
                {status?.deliveries ?? 0}
              </p>
            </>
          ) : panel || page === 'overview' ? (
            home
          ) : page === 'workspace' || page === 'storage' ? (
            <Workspaces key={page} page={page} zh={zh} call={api.workspace} />
          ) : page === 'settings' ? (
            <>
              {preferences}
              {setup}
              <Distribution zh={zh} call={api.distribution} />
            </>
          ) : page === 'spaces' ? (
            <>
              {service}
              <Connections
                key={hint?.page === 'spaces' ? hint.server : ''}
                server={hint?.page === 'spaces' ? hint.server : undefined}
                zh={zh}
                call={api.pair}
              />
            </>
          ) : page === 'resources' ? (
            <>
              <button type="button" onClick={() => go('agents')}>
                {t('前往 Agents 调整本机后台额度与授权', 'Manage local background quota and approvals in Agents')}
              </button>
              <Resources zh={zh} call={api.resources} />
            </>
          ) : page === 'logs' ? (
            <section>
              <div className="rd-actions">
                <button type="button" disabled={!!busy} onClick={() => run('doctor')}>
                  {t('读取诊断', 'Read diagnostics')}
                </button>
                <button type="button" disabled={!!busy} onClick={() => run('logs')}>
                  {t('最近 100 条审计记录', 'Last 100 audit events')}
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
              {status?.events && (
                <div className="rd-actions">
                  <label>
                    {t('查找记录', 'Search events')}
                    <input type="search" value={filter} onChange={(e) => search(e.target.value)} />
                  </label>
                  <label>
                    {t('开始日期 (UTC)', 'From (UTC)')}
                    <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
                  </label>
                  <label>
                    {t('截止日期 (UTC)', 'Through (UTC)')}
                    <input type="date" value={through} onChange={(e) => setThrough(e.target.value)} />
                  </label>
                  <label>
                    {t('模块', 'Module')}
                    <select value={moduleFilter} onChange={(e) => setModuleFilter(e.target.value)}>
                      <option value="">{t('全部模块', 'All modules')}</option>
                      <option value="service">{t('服务', 'Service')}</option>
                      <option value="connections">{t('连接', 'Connections')}</option>
                      <option value="runtime">{t('运行与工具', 'Runtime and tools')}</option>
                      <option value="workspace">{t('工作环境', 'Workspace')}</option>
                      <option value="resources">{t('资源', 'Resources')}</option>
                      <option value="distribution">{t('分发', 'Distribution')}</option>
                    </select>
                  </label>
                  {invalidRange && (
                    <span role="alert">{t('截止日期不能早于开始日期', 'End date precedes start date')}</span>
                  )}
                  <label>
                    <input type="checkbox" checked={failedOnly} onChange={(e) => onlyFailures(e.target.checked)} />
                    {t('仅失败', 'Failures only')}
                  </label>
                </div>
              )}
              {status && (events || status.diagnostics) && !(events && invalidRange) && (
                <details>
                  <summary>{t('预览本地诊断包', 'Preview local diagnostics')}</summary>
                  <p>
                    {t(
                      '仅包含当前检查或筛选后的审计记录，不上传。',
                      'Only the current check or filtered audit events. No upload.',
                    )}
                  </p>
                  <pre style={{ overflow: 'auto' }}>{bundle}</pre>
                  <a
                    download="koi-diagnostics.json"
                    href={`data:application/json;charset=utf-8,${encodeURIComponent(bundle)}`}
                  >
                    {t('确认并导出', 'Confirm export')}
                  </a>
                </details>
              )}
              {events?.map((event) => (
                <p key={event.id}>
                  {event.at} · {event.source} · {event.action} · {event.outcome} · {event.id.slice(-8)}
                </p>
              ))}
            </section>
          ) : (
            <>
              {page === 'tools' && <ToolManager zh={zh} call={api.runtime} pick={pick} />}
              <Runtime
                selected={hint?.page === 'history' ? hint.run : undefined}
                key={page}
                page={page}
                zh={zh}
                call={api.runtime}
                saveLimit={api.resources}
              />
            </>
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
      {panel && <small className="rd-version">{version}</small>}
    </div>
  )
}
