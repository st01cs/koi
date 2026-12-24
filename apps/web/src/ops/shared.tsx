import { actorLabel } from '../ui.tsx'
import type { Member } from '../model.ts'
import { useQuery } from '@tanstack/react-query'
import { createContext, type FormEvent, type ReactNode, useContext, useState } from 'react'
import { type Client, ClientError, type Issue, type Page, type Project } from '../../../../packages/sdk/index.ts'

export type OpsProps = {
  pending?: ReactNode
  page: 'agents' | 'inbox' | 'automation' | 'settings' | 'runs' | 'reports'
  client: Client
  actor: Member
  project: Project
  lang: 'zh' | 'en'
  actors: Member[]
  issues: Issue[]
  refresh: () => void
  openIssue: (id: string) => void
}
export type Translate = (zh: string, en: string) => string
export type OpsContext = OpsProps & {
  t: Translate
  admin: boolean
  writable: boolean
  who: (id: string) => string
  date: (value: string) => string
  save: (path: string, body: unknown, method?: 'POST' | 'PATCH' | 'DELETE') => Promise<boolean>
}
export const Context = createContext<OpsContext | null>(null)
export function useOps() {
  const value = useContext(Context)
  if (!value) throw new Error('Missing Ops context')
  return value
}
export function message(e: unknown) {
  return e instanceof ClientError ? `${e.message} (${e.code})` : e instanceof Error ? e.message : String(e)
}
export function useRows<T>(path: string, poll = false, enabled = true) {
  const { client } = useOps()
  const query = useQuery({
    queryKey: [path],
    queryFn: () => client.get<Page<T>>(path),
    enabled,
    refetchInterval: poll ? 12000 : false,
  })
  return { ...query, items: query.data?.items ?? [] }
}
type Loading = { isLoading: boolean; error: Error | null; refetch: () => Promise<unknown> }
export function Results({ query, empty, children }: { query: Loading; empty: boolean; children: ReactNode }) {
  const { t } = useOps()
  if (query.error)
    return (
      <div className="o-alert" role="alert">
        {message(query.error)}{' '}
        <button type="button" onClick={() => void query.refetch()}>
          {t('重试', 'Retry')}
        </button>
      </div>
    )
  if (query.isLoading) return <p role="status">{t('正在加载…', 'Loading…')}</p>
  return empty ? <p className="o-empty">{t('暂无记录', 'No records yet')}</p> : children
}
export function IssueLink({ id }: { id: string }) {
  const { issues, openIssue, t } = useOps()
  const item = issues.find((i) => i.id === id)
  return (
    <button type="button" className="o-link" onClick={() => openIssue(id)}>
      {item ? `${item.key} · ${item.title}` : `${t('工作项', 'Issue')} ${id.slice(0, 8)}`}
    </button>
  )
}
const zhStatus: Record<string, string> = {
  active: '正常',
  archived: '已归档',
  unknown: '未知',
  suspended: '已暂停',
  paused: '已暂停',
  enabled: '已启用',
  disabled: '已禁用',
  online: '在线',
  offline: '离线',
  stopped: '已停止',
  pending: '待处理',
  queued: '排队中',
  revoked: '已撤销',
  paired: '已配对',
  open: '待处理',
  approved: '已批准',
  declined: '已拒绝',
  accepted: '已接受',
  resolved: '已解决',
  changes: '需修改',
  approve: '批准',
  waived: '已豁免',
  passed: '已通过',
  superseded: '已替代',
  member: '成员',
  admin: '管理员',
  viewer: '只读',
  none: '无权限',
  running: '执行中',
  failed: '失败',
  succeeded: '成功',
  skipped: '已跳过',
  lost: '失联',
  canceled: '已取消',
}
export function Badge({ value, label }: { value: string; label?: string }) {
  const { t } = useOps()
  return (
    <span className="o-badge" data-state={value}>
      {label ?? t(zhStatus[value] ?? value, value)}
    </span>
  )
}
export function Tabs({
  tabs,
  initial,
}: {
  tabs: Record<string, { label: string; content: ReactNode }>
  initial?: string
}) {
  const [active, setActive] = useState(initial ?? Object.keys(tabs)[0] ?? '')
  return (
    <>
      <div className="o-tabs">
        {Object.entries(tabs).map(([id, { label }]) => (
          <button
            type="button"
            key={id}
            data-testid={`tab-${id}`}
            aria-pressed={active === id}
            onClick={() => setActive(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <div key={active} className="o-stack">
        {tabs[active]?.content}
      </div>
    </>
  )
}
export function ActorOptions({ agents = false }: { agents?: boolean }) {
  const { actors, client } = useOps()
  return (
    <>
      {actors
        .filter((a) => a.status === 'active' && (!agents || a.type === (client.version === 'v2' ? 'bot' : 'agent')))
        .map((a) => (
          <option key={a.id} value={a.id}>
            {actorLabel(a)}
          </option>
        ))}
    </>
  )
}
export function IssueSelect({ items }: { items?: Issue[] }) {
  const { issues, t } = useOps()
  return (
    <label>
      {t('工作项', 'Issue')}
      <select name="issueId" required defaultValue="">
        <option value="">{t('选择工作项', 'Select issue')}</option>
        {(items ?? issues).map((i) => (
          <option key={i.id} value={i.id}>
            {i.key} · {i.title}
          </option>
        ))}
      </select>
    </label>
  )
}
export function fields(e: FormEvent<HTMLFormElement>) {
  e.preventDefault()
  return new FormData(e.currentTarget)
}
export const text = (f: FormData, key: string) => String(f.get(key) ?? '').trim()
export const split = (s: string) =>
  Array.from(
    new Set(
      s
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  )
export const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
export const str = (value: unknown) => (typeof value === 'string' ? value : '')
export function ReasonButton({
  path,
  label,
  target,
  body = {},
  patch = false,
}: {
  path: string
  label: string
  target: string
  body?: Record<string, unknown>
  patch?: boolean
}) {
  const { t, save } = useOps()
  return (
    <button
      type="button"
      className="o-danger"
      onClick={() => {
        const reason = window
          .prompt(`${label} · ${target}\n${t('请输入操作理由以确认', 'Enter a reason to confirm')}`)
          ?.trim()
        if (reason) void save(path, { ...body, reason }, patch ? 'PATCH' : 'POST')
      }}
    >
      {label}
    </button>
  )
}
