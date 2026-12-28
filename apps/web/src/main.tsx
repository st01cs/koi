import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query'
import { createRootRoute, createRouter, ErrorComponent, RouterProvider, useRouterState } from '@tanstack/react-router'
import {
  Activity,
  ArrowRight,
  Bot,
  ChartColumn,
  Check,
  ChevronRight,
  ChevronsUpDown,
  Columns3,
  Command,
  Ellipsis,
  FileInput,
  FolderKanban,
  Inbox,
  Languages,
  Layers3,
  List,
  LogOut,
  MessagesSquare,
  Monitor,
  Moon,
  Network,
  NotebookText,
  PanelLeft,
  Plus,
  Search,
  Settings2,
  SquareUserRound,
  Star,
  Sun,
  Workflow,
} from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  type Bot as BotProfile,
  Client,
  ClientError,
  type Issue,
  type Me,
  type Page,
  type Project,
  product,
  type RecordItem,
  type Workspace,
} from '../../../packages/sdk/index.ts'
import MyWork, { PendingList, usePending } from './bots/MyWork.tsx'
import {
  defaults,
  type LocationState,
  type Member,
  route,
  type View,
  workspaceMembers,
  workspaceView,
} from './model.ts'
import {
  Avatar,
  Current,
  type Lang,
  Language,
  Modal,
  Notice,
  Recovery,
  useAction,
  useGet,
  useIssues,
  useText,
} from './ui.tsx'
import { Work } from './Work.tsx'

const Messages = lazy(() => import('./bots/Messages.tsx'))
const CreateIssue = lazy(() => import('./Detail.tsx').then((m) => ({ default: m.CreateIssue })))
const Detail = lazy(() => import('./Detail.tsx').then((m) => ({ default: m.Detail })))
const Docs = lazy(() => import('./Detail.tsx').then((m) => ({ default: m.Docs })))

import './style.css'

const BotCenter = lazy(() => import('./bots/BotCenter.tsx'))
const RunnerSettings = lazy(() => import('./runners/RunnerSettings.tsx'))
const Ops = lazy(() => import('./Ops.tsx'))
const Import = lazy(() => import('./Import.tsx'))
const cache = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15000 } } })
const preloadErrors = new WeakSet<Error>()
window.addEventListener('vite:preloadError', ({ payload }) => {
  if (payload instanceof Error) preloadErrors.add(payload)
})
const router = createRouter({ routeTree: createRootRoute({ component: App, errorComponent: RouteError }) })
function RouteError({ error }: { error: unknown }) {
  if (!(error instanceof Error && preloadErrors.has(error))) return <ErrorComponent error={error} />
  const en = localStorage.lang === 'en'
  return (
    <main className="w-auth">
      <section className="w-login w-stack">
        <p role="alert">{en ? 'Part of this page failed to load.' : '部分页面内容加载失败。'}</p>
        <button type="button" className="w-btn primary" data-testid="chunk-reload" onClick={() => location.reload()}>
          {en ? 'Reload page' : '刷新页面'}
        </button>
      </section>
    </main>
  )
}
function go(changes: Partial<LocationState>, replace = false) {
  const state = { ...route.parse(router.state.location.search), ...changes }
  const search = Object.fromEntries(Object.entries(state).filter(([k, v]) => v && v !== Reflect.get(defaults, k)))
  void router.navigate({ to: '/', search, replace })
}
const origin = location.origin
const guest = new Client({ baseUrl: origin })
function App() {
  const search = useRouterState({ select: (s) => s.location.search })
  const loc = route.parse(search)
  const [lang, setLang] = useState<Lang>(localStorage.lang === 'en' ? 'en' : 'zh')
  const [theme, setTheme] = useState(localStorage.theme || 'light')
  const session = useGet<Me>(guest, '/me')
  const me = session.error ? undefined : session.data
  const space = me?.workspaces.find((s) => s.id === loc.space) ?? me?.workspace ?? me?.workspaces[0]
  const workspaceId = space?.id
  const botModel = space?.botModel === true
  const client = useMemo(
    () =>
      workspaceId ? new Client({ baseUrl: origin, workspace: workspaceId, version: botModel ? 'v2' : 'v1' }) : guest,
    [workspaceId, botModel],
  )
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en'
    localStorage.lang = lang
    localStorage.theme = theme
    document.title = product.name
  }, [lang, theme])
  const pref = (
    <div className="w-row w-pref">
      <button
        type="button"
        className="w-icon"
        title={lang === 'zh' ? 'English' : '中文'}
        data-testid="language"
        onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
      >
        <Languages size={17} />
      </button>
      <button
        type="button"
        title={lang === 'zh' ? '切换主题' : 'Change theme'}
        className="w-icon"
        data-testid="theme"
        onClick={() => setTheme(theme === 'light' ? 'dark' : theme === 'dark' ? 'system' : 'light')}
      >
        {theme === 'light' ? <Sun /> : theme === 'dark' ? <Moon /> : <Monitor />}
      </button>
    </div>
  )
  return (
    <Language.Provider value={lang}>
      {me && space ? (
        <WorkspaceView
          key={space.id}
          {...{ me, space, client, pref }}
          loc={{ ...loc, view: workspaceView(loc.view, botModel, !loc.project && !('view' in search)) }}
        />
      ) : (
        <main className="w-auth">
          <div className="w-tools">{pref}</div>
          <section className="w-login w-stack">
            <div className="w-row">
              <Logo />
              {product.name}
            </div>
            {session.isPending ? (
              '…'
            ) : session.error && !(session.error instanceof ClientError && session.error.status === 401) ? (
              <Notice error={session.error} retry={session.refetch} />
            ) : me ? (
              <NewSpace />
            ) : (
              <Auth />
            )}
          </section>
        </main>
      )}
    </Language.Provider>
  )
}
const koiIcon = new URL('../../../packages/brand/koi.svg?no-inline', import.meta.url).href
function Logo() {
  return <img className="w-logo" src={koiIcon} alt="" width={32} height={32} />
}
function Auth() {
  const [signup, set] = useState(false),
    t = useText(),
    a = useAction()
  return (
    <form
      className="w-stack"
      onSubmit={(e) => {
        e.preventDefault()
        const body = Object.fromEntries(new FormData(e.currentTarget))
        void a.run(async () => {
          const me = await guest.post<Me>(signup ? '/register' : '/login', body)
          cache.setQueryData([undefined, '/me'], me)
        })
      }}
    >
      <h1>{signup ? t('创建账号', 'Create account') : t('登录工作空间', 'Sign in')}</h1>
      {signup && (
        <label>
          {t('姓名', 'Name')}
          <input name="name" autoComplete="name" required />
        </label>
      )}
      <label>
        {t('邮箱', 'Email')}
        <input type="email" name="email" autoComplete="email" required />
      </label>
      <label>
        {t('密码', 'Password')}
        <input name="password" type="password" autoComplete={signup ? 'new-password' : 'current-password'} required />
      </label>
      <Notice error={a.error} />
      <button type="submit" data-testid="auth-submit" className="w-btn primary" disabled={a.busy}>
        {signup ? t('注册', 'Register') : t('登录', 'Sign in')}
        <ArrowRight size={16} />
      </button>
      <button
        className="w-btn flat"
        type="button"
        data-testid="auth-switch"
        onClick={() => {
          a.reset()
          set(!signup)
        }}
      >
        {signup ? t('已有账号？登录', 'Already registered? Sign in') : t('创建账号', 'Create account')}
      </button>
    </form>
  )
}
function NewSpace({ close }: { close?: () => void }) {
  const t = useText(),
    a = useAction()
  return (
    <form
      className="w-stack"
      onSubmit={(e) => {
        e.preventDefault()
        const name = new FormData(e.currentTarget).get('workspace')
        void a.run(async () => {
          const w = await guest.v2<Workspace>('POST', '/workspaces', { name })
          await cache.invalidateQueries({ queryKey: [undefined, '/me'] })
          go({ ...defaults, space: w.id })
          close?.()
        })
      }}
    >
      <label>
        {t('工作空间名称', 'Workspace name')}
        <input name="workspace" data-testid="workspace-name" required autoFocus />
      </label>
      <p className="w-small">
        {t(
          '新工作空间使用 Bot 中心。无需配置模型即可管理项目。',
          'New workspaces include Bot Center. You can manage projects without a model.',
        )}
      </p>
      <Notice error={a.error} />
      <button type="submit" className="w-btn primary" data-testid="workspace-submit" disabled={a.busy}>
        {t('创建工作空间', 'Create workspace')}
      </button>
    </form>
  )
}
function NewProject({ client, close }: { client: Client; close: () => void }) {
  const t = useText(),
    a = useAction(),
    [mode, set] = useState('empty')
  return (
    <form
      className="w-stack"
      onSubmit={(e) => {
        e.preventDefault()
        const form = new FormData(e.currentTarget)
        void a.run(async () => {
          const p = await client.post<Project>('/projects', {
            name: form.get('project'),
            key: String(form.get('key')).toUpperCase(),
          })
          await cache.invalidateQueries({ queryKey: [client.workspace, '/projects'] })
          go({
            ...defaults,
            space: client.workspace ?? '',
            project: p.id,
            view: mode === 'import' ? 'import' : 'board',
          })
          close()
        })
      }}
    >
      <label>
        {t('项目名称', 'Project name')}
        <input autoFocus required name="project" />
      </label>
      <label>
        {t('项目编号前缀', 'Project key')}
        <input name="key" required placeholder="WEB" />
      </label>
      <label>
        {t('开始方式', 'Start with')}
        <select value={mode} onChange={(e) => set(e.target.value)}>
          <option value="empty">{t('空白项目', 'Empty project')}</option>
          <option value="import">{t('从 Jira 导入', 'Import Jira')}</option>
        </select>
      </label>
      <Notice error={a.error} />
      <button type="submit" className="w-btn primary" data-testid="project-submit" disabled={a.busy}>
        {t('创建项目', 'Create project')}
      </button>
    </form>
  )
}
type Panel = 'project' | 'workspace' | 'search' | 'help' | 'account' | 'spaces' | Partial<Issue> | null
function WorkspaceView({
  me,
  space,
  client,
  loc,
  pref,
}: {
  me: Me
  space: Workspace
  client: Client
  loc: LocationState
  pref: React.ReactNode
}) {
  const t = useText(),
    query = useQueryClient(),
    auth = useAction()
  const lang: Lang = t('zh', 'en') === 'zh' ? 'zh' : 'en'
  const [panel, set] = useState<Panel>(null),
    [collapsed, collapse] = useState(false),
    [search, term] = useState(''),
    [msg, notify] = useState('')
  const [stars, star] = useState<string[]>(() => JSON.parse(localStorage.starred || '[]'))
  const projects = useGet<Page<Project>>(client, '/projects'),
    actors = useGet<Page<Member>>(client, space.botModel ? '/members' : '/actors'),
    bots = useGet<Page<BotProfile>>(client, space.botModel ? '/bots' : '')
  const project = projects.error
    ? undefined
    : (projects.data?.items.find((p) => p.id === loc.project) ?? projects.data?.items[0])
  const people = space.botModel
      ? workspaceMembers(actors.error ? [] : (actors.data?.items ?? []), bots.error ? [] : (bots.data?.items ?? []))
      : (actors.data?.items ?? []),
    actor = people.find((a) => a.id === me.actor.id) ?? (space.botModel ? { ...me.actor, role: space.role } : me.actor)
  const personal = space.botModel && loc.view === 'mine'
  const standaloneSettings = space.botModel && !project && loc.view === 'settings'
  const workspacePage = standaloneSettings || personal || loc.view === 'messages' || loc.view === 'bots'
  const data = useIssues(client, workspacePage && !loc.issue && !panel ? undefined : project?.id)
  const quick = useGet<Page<Issue>>(
    client,
    panel === 'search' && project && search.trim()
      ? `/issues?projectId=${project.id}&limit=8&q=${encodeURIComponent(search.trim())}`
      : '',
  )
  const cycles = useGet<Page<RecordItem>>(client, project ? `/records?kind=sprint&projectId=${project.id}` : '')
  const inbox = useGet<Page<RecordItem>>(client, space.botModel ? '' : '/inbox')
  const pending = usePending(client, actor.id)
  const count = space.botModel
    ? pending.error
      ? 0
      : (pending.data?.total ?? 0)
    : (inbox.data?.items.filter((n) => !n.data.read).length ?? 0)
  const issues = useMemo(() => data.data?.pages.flatMap((p) => p.items) ?? [], [data.data]),
    sprints = cycles.data?.items ?? []
  const refresh = useCallback(() => {
    void query.invalidateQueries({ queryKey: [space.id] })
  }, [space.id, query])
  useEffect(() => {
    const events = new EventSource(
      `${space.botModel ? product.apiV2 : product.api}/stream?workspaceId=${encodeURIComponent(space.id)}`,
    )
    let timer: number | undefined
    events.onmessage = () => {
      clearTimeout(timer)
      timer = window.setTimeout(refresh, 200)
    }
    const interval = setInterval(() => {
      if (!document.hidden) refresh()
    }, 30000)
    return () => {
      events.close()
      clearTimeout(timer)
      clearInterval(interval)
    }
  }, [refresh, space.id, space.botModel])
  useEffect(() => {
    if (msg) {
      const timer = setTimeout(() => notify(''), 3400)
      return () => clearTimeout(timer)
    }
  }, [msg])
  const close = () => set(null),
    create = (initial: Partial<Issue> = {}) => set(initial),
    openIssue = (id: string) => {
      close()
      go({ view: loc.view, issue: id, record: '', project: project?.id ?? '', space: space.id })
    }
  function navigate(view: View) {
    go({ view, bot: '', botTab: '', issue: '', record: '', doc: '', project: project?.id ?? '', space: space.id })
    close()
    if (innerWidth < 800) collapse(false)
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (panel || loc.issue || !project || document.querySelector('[role=dialog]')) return
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault()
        term('')
        set('search')
        return
      }
      if (
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        (e.target instanceof HTMLElement && e.target.closest('input,textarea,select,[contenteditable=true]'))
      )
        return
      if (e.key === 'c' && (!space.botModel || actor.role !== 'viewer')) create()
      if (e.key === '?') set('help')
      if (e.key === 'j' || e.key === 'k') {
        const buttons = Array.from(document.querySelectorAll<HTMLElement>('[data-work]'))
        const index = document.activeElement instanceof HTMLElement ? buttons.indexOf(document.activeElement) : -1
        buttons[(index + (e.key === 'j' ? 1 : -1) + buttons.length) % buttons.length]?.focus()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const links = {
    inbox: [Inbox, t('收件箱', 'Inbox')],
    mine: [SquareUserRound, t('我的工作', 'My work')],
    messages: [MessagesSquare, t('消息', 'Messages')],
    agents: [Bot, 'Agent'],
    bots: [Bot, t('Bot 中心', 'Bot Center')],
    runs: [Activity, t('执行记录', 'Runs')],
    docs: [NotebookText, t('知识库', 'Docs')],
    automation: [Workflow, t('自动化', 'Automations')],
    settings: [Settings2, space.botModel ? t('空间设置', 'Workspace settings') : t('设置', 'Settings')],
    import: [FileInput, t('导入 Jira', 'Import Jira')],
    reports: [ChartColumn, t('报表', 'Reports')],
    board: [Columns3, t('看板', 'Board')],
    list: [List, t('列表', 'List')],
    tree: [Network, t('树视图', 'Tree')],
    sprint: [Layers3, t('迭代', 'Sprints')],
  } as const
  const tabs = ['board', 'list', 'tree', 'sprint'] as const
  const planning = tabs.some((x) => x === loc.view)
  function link(v: View) {
    const [Icon, label] = links[v]
    return (
      <button
        type="button"
        key={v}
        data-testid={`nav-${v}`}
        onClick={() => navigate(v)}
        className={
          'w-nav ' +
          (v === loc.view || (space.botModel && loc.view === 'automation' && v === 'settings') ? 'active' : '')
        }
      >
        <Icon size={16} />
        {label}
        {v === 'inbox' && !!count && <b>{count}</b>}
      </button>
    )
  }
  const change = (p: Project) => {
    go({ ...defaults, project: p.id, space: space.id })
    if (innerWidth < 800) collapse(false)
  }
  const active = project && stars.includes(project.id)
  const shared = { client, lang, actor, actors: people, issues, refresh, openIssue }
  const accessError = [actors.error, !workspacePage && data.error].find(
    (e) => e instanceof ClientError && [401, 403].includes(e.status),
  )
  const center =
    loc.view === 'bots' &&
    (actors.error ? (
      <Notice error={actors.error} retry={refresh} />
    ) : actors.data ? (
      <BotCenter {...shared} {...{ project, loc, go, notify, create }} />
    ) : (
      <div className="w-empty">…</div>
    ))
  const start = projects.data && !project && !projects.error && (
    <section className="w-login w-stack">
      <h1>{t('开始第一个项目', 'Start a project')}</h1>
      <NewProject client={client} close={close} />
    </section>
  )
  const queue = {
    pending,
    actors: people,
    projects: projects.error ? [] : (projects.data?.items ?? []),
    go: (changes: Partial<LocationState>) =>
      go({ space: space.id, view: loc.view, project: project?.id ?? '', ...changes }),
  }
  const requests = space.botModel ? <PendingList {...queue} /> : undefined
  const entry =
    workspacePage &&
    (accessError ? (
      <Notice error={accessError} retry={refresh} />
    ) : projects.isPending ? (
      <div role="status" className="w-empty">
        …
      </div>
    ) : standaloneSettings ? (
      <section className="r-standalone">
        <div className="w-stack" data-testid="tab-runners">
          <h1>{t('空间设置', 'Workspace settings')}</h1>
          <RunnerSettings {...shared} />
        </div>
      </section>
    ) : personal ? (
      <MyWork
        {...queue}
        {...{ client, actor, create }}
        bots={bots.error ? [] : (bots.data?.items ?? [])}
        newProject={() => set('project')}
      >
        {panel !== 'project' && ['owner', 'admin'].includes(actor.role) && start}
      </MyWork>
    ) : loc.view === 'messages' ? (
      <Messages {...shared} go={queue.go} projects={queue.projects} />
    ) : (
      center
    ))
  const content = accessError ? (
    <Notice error={accessError} retry={refresh} />
  ) : (
    project && (
      <Current.Provider value={{ ...shared, project, sprints, loc, go, create, notify }}>
        <Suspense fallback={<div className="w-empty">…</div>}>
          {entry ? (
            entry
          ) : loc.view === 'docs' ? (
            <Docs />
          ) : loc.view === 'import' ? (
            <Import {...{ client, project, lang, refresh }} />
          ) : loc.view === 'settings' ||
            loc.view === 'reports' ||
            loc.view === 'agents' ||
            loc.view === 'automation' ||
            loc.view === 'inbox' ||
            loc.view === 'runs' ? (
            <Ops {...shared} project={project} page={loc.view} pending={requests} />
          ) : (
            <>
              <div className="w-headline w-row">
                {planning ? (
                  <>
                    <span className="w-tile">
                      <FolderKanban size={21} />
                    </span>
                    <h1>{project.name}</h1>
                    <button
                      type="button"
                      className="w-icon"
                      title={t('收藏', 'Favorite')}
                      onClick={() => {
                        const s = active ? stars.filter((id) => id !== project.id) : [project.id, ...stars]
                        star(s)
                        localStorage.starred = JSON.stringify(s)
                      }}
                    >
                      <Star size={17} fill={active ? '#e7ac32' : 'none'} color={active ? '#e7ac32' : undefined} />
                    </button>
                  </>
                ) : (
                  <h1>{links.mine[1]}</h1>
                )}
                <span className="w-grow" />
                <button type="button" className="w-btn primary" data-testid="create-issue" onClick={() => create()}>
                  <Plus size={16} />
                  {t('新建工作项', 'New issue')}
                  <kbd>C</kbd>
                </button>
              </div>
              {planning && <div className="w-tabs">{tabs.map(link)}</div>}
              <Notice error={data.error || actors.error || bots.error || cycles.error} retry={refresh} />
              {data.isPending ? <div className="w-empty">…</div> : <Work key={project.id} />}
            </>
          )}
          {loc.issue && <Detail key={loc.issue} />}
          {typeof panel === 'object' && panel && <CreateIssue initial={panel} close={close} />}
        </Suspense>
      </Current.Provider>
    )
  )
  const shell = (
    <div className={'w-app ' + (collapsed ? 'toggle' : '')}>
      <button type="button" aria-label="Close" className="w-shade" onClick={() => collapse(false)} />
      <aside className="w-sidebar">
        <button type="button" className="w-brand w-row" data-testid="workspace-menu" onClick={() => set('spaces')}>
          <Logo />
          <strong>{space.name}</strong>
          <ChevronsUpDown size={15} />
        </button>
        <button
          type="button"
          className="w-search w-row"
          data-testid="search"
          onClick={() => {
            term('')
            set('search')
          }}
        >
          <Search size={16} />
          {t('搜索', 'Search')}
          <kbd>⌘ K</kbd>
        </button>
        {space.botModel ? (
          <>
            {link('mine')}
            {link('messages')}
            {link('inbox')}
            {link('bots')}
          </>
        ) : (
          project && (
            <>
              {link('inbox')}
              {link('mine')}
            </>
          )
        )}
        {project && link('docs')}
        <div className="w-section">
          {t('项目', 'Projects')}
          {(!space.botModel || ['admin', 'owner'].includes(actor.role)) && (
            <button
              type="button"
              className="w-icon"
              data-testid="project-menu"
              title={t('新建项目', 'New project')}
              onClick={() => {
                set('project')
                if (space.botModel && innerWidth < 800) collapse(false)
              }}
            >
              <Plus size={15} />
            </button>
          )}
        </div>
        {(!space.botModel || !projects.error) &&
          projects.data?.items
            .slice()
            .sort((a, b) => Number(stars.includes(b.id)) - Number(stars.includes(a.id)))
            .map((p) => (
              <button
                type="button"
                key={p.id}
                data-testid={project?.id === p.id && !planning ? 'nav-board' : `project-${p.key}`}
                className={'w-nav ' + (project?.id === p.id && planning ? 'active' : '')}
                onClick={() => change(p)}
              >
                <FolderKanban size={16} />
                <span className="w-trunc">{p.name}</span>
                {stars.includes(p.id) && <Star size={12} />}
              </button>
            ))}
        {!project && space.botModel && link('settings')}
        {project && (
          <>
            <div className="w-section">{t('工作空间', 'Workspace')}</div>
            {!space.botModel && link('agents')}
            {!space.botModel && link('runs')}
            {!space.botModel && link('automation')}
            {link('reports')}
            <span className="w-grow" />
            {link('import')}
            {link('settings')}
          </>
        )}
        <button type="button" className="w-account w-row" onClick={() => set('account')}>
          <Avatar actor={actor} size={29} />
          <span className="w-trunc">{actor.name}</span>
          <ChevronsUpDown size={15} />
        </button>
      </aside>
      <main className="w-page">
        <header className="w-top w-row">
          <button
            type="button"
            className="w-icon"
            aria-label={t('侧边栏', 'Sidebar')}
            onClick={() => collapse(!collapsed)}
          >
            <PanelLeft />
          </button>
          <i />
          <span className="w-crumb">{planning ? t('项目', 'Projects') : space.name}</span>
          <ChevronRight size={13} />
          <strong className="w-trunc">{planning ? project?.name : links[loc.view][1]}</strong>
          <span className="w-grow" />
          <button type="button" className="w-people" title={t('成员', 'Members')} onClick={() => navigate('settings')}>
            {people.slice(0, 4).map((a) => (
              <Avatar actor={a} key={a.id} size={26} />
            ))}
            {people.length > 4 && <span>+{people.length - 4}</span>}
          </button>
          <i />
          {pref}
          <button type="button" className="w-icon" title={t('快捷键', 'Shortcuts')} onClick={() => set('help')}>
            <Command />
          </button>
        </header>
        <Notice error={projects.error} retry={refresh} />
        {project ? (
          content
        ) : entry ? (
          <Suspense fallback={<div className="w-empty">…</div>}>{entry}</Suspense>
        ) : space.botModel && loc.view === 'inbox' ? (
          <section className="b-center">{requests}</section>
        ) : (
          start
        )}
        {space.botModel && (
          <nav className="e-mobile" aria-label={t('底部导航', 'Mobile navigation')}>
            {(['mine', 'messages', 'inbox', 'bots'] as const).map((id) => {
              const [Icon, label] = links[id]
              return (
                <button
                  type="button"
                  key={id}
                  data-testid={`mobile-${id}`}
                  aria-current={loc.view === id ? 'page' : undefined}
                  onClick={() => navigate(id)}
                >
                  <Icon size={19} />
                  {id === 'bots' ? 'Bots' : label}
                </button>
              )
            })}
            <button type="button" data-testid="mobile-more" onClick={() => collapse(true)}>
              <Ellipsis size={19} />
              {t('更多', 'More')}
            </button>
          </nav>
        )}
      </main>
      {msg && (
        <div className="w-toast" role="status">
          {msg}
        </div>
      )}
      {panel === 'project' && (
        <Modal title={t('新建项目', 'New project')} close={close}>
          <NewProject client={client} close={close} />
        </Modal>
      )}
      {panel === 'account' && (
        <Modal title={actor.name} close={close}>
          <Notice error={auth.error} />
          <button
            type="button"
            className="w-btn"
            onClick={() =>
              auth.run(async () => {
                await guest.post('/logout')
                location.replace('/')
              })
            }
          >
            <LogOut size={15} />
            {t('退出登录', 'Sign out')}
          </button>
        </Modal>
      )}
      {panel === 'spaces' && (
        <Modal title={t('工作空间', 'Workspaces')} close={close}>
          {me.workspaces.map((s) => (
            <button
              type="button"
              className="w-nav"
              key={s.id}
              onClick={() => {
                close()
                go({ ...defaults, space: s.id })
              }}
            >
              {s.name}
              {space.id === s.id && <Check size={16} />}
            </button>
          ))}
          <button type="button" className="w-btn" data-testid="workspace-new" onClick={() => set('workspace')}>
            <Plus size={16} />
            {t('工作空间', 'Workspace')}
          </button>
        </Modal>
      )}
      {panel === 'workspace' && (
        <Modal title={t('新建工作空间', 'New workspace')} close={close}>
          <NewSpace close={close} />
        </Modal>
      )}
      {panel === 'help' && (
        <Modal title={t('快捷键', 'Shortcuts')} close={close}>
          {[
            'C · ' + t('新建工作项', 'New issue'),
            '⌘ / Ctrl + K · ' + t('搜索', 'Search'),
            'J / K · ' + t('移动焦点', 'Move focus'),
            'Enter · ' + t('打开', 'Open'),
            'Esc · ' + t('关闭', 'Close'),
          ].map((x) => (
            <p key={x}>{x}</p>
          ))}
        </Modal>
      )}
      {panel === 'search' && (
        <Modal title={t('搜索当前项目', 'Search project')} close={close}>
          <input
            data-testid="search-input"
            autoFocus
            placeholder={t('输入编号、标题或命令', 'Key, title or command')}
            value={search}
            onChange={(e) => term(e.target.value)}
          />
          <Notice error={quick.error} />
          {(!space.botModel || !quick.error) &&
            (search.trim() ? (quick.data?.items ?? []) : issues).slice(0, 8).map((i) => (
              <button type="button" className="w-nav" key={i.id} onClick={() => openIssue(i.id)}>
                {i.key} {i.title}
              </button>
            ))}
          {Object.keys(links)
            .filter((v): v is View => Object.hasOwn(links, v))
            .filter((v) => workspaceView(v, !!space.botModel) === v)
            .filter((v) => links[v][1].toLowerCase().includes(search.toLowerCase()))
            .map((v) => (
              <button type="button" className="w-nav" key={v} onClick={() => navigate(v)}>
                {links[v][1]}
              </button>
            ))}
        </Modal>
      )}
    </div>
  )
  return <Recovery.Provider value={space.botModel ? refresh : undefined}>{shell}</Recovery.Provider>
}
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={cache}>
    <link rel="icon" type="image/svg+xml" href={koiIcon} />
    <RouterProvider router={router} />
  </QueryClientProvider>,
)
