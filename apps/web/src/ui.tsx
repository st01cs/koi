import { createContext, lazy, Suspense, useContext, useState, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { useQuery, useInfiniteQuery } from '@tanstack/react-query'
import {
  Bot,
  UserRound,
  X,
  Circle,
  CircleDashed,
  CircleDot,
  CircleCheck,
  CircleX,
  CircleGauge,
  Bug,
  SquareCheck,
  Bookmark,
  Zap,
  ChevronUp,
  Microscope,
  AlertOctagon,
  Minus,
} from 'lucide-react'
import {
  ClientError,
  type Actor,
  type Client,
  type Project,
  type Issue,
  type Page,
  type RecordItem,
} from '../../../packages/sdk/index.ts'
import type { LocationState, Member } from './model.ts'

export type Lang = 'zh' | 'en'
export const Language = createContext<Lang>('zh')
export function useText() {
  const lang = useContext(Language)
  return (zh: string, en: string) => (lang === 'zh' ? zh : en)
}
export interface Scope {
  client: Client
  actor: Actor
  project: Project
  actors: Actor[]
  issues: Issue[]
  sprints: RecordItem[]
  loc: LocationState
  go: (changes: Partial<LocationState>, replace?: boolean) => void
  refresh: () => void
  create: (initial?: Partial<Issue>) => void
  openIssue: (id: string) => void
  notify: (message: string) => void
}
export const Current = createContext<Scope | null>(null)
export function useScope() {
  const scope = useContext(Current)
  if (!scope) throw Error('Missing workspace')
  return scope
}
export function useGet<T>(client: Client, path: string) {
  return useQuery({
    queryKey: [client.workspace, path],
    queryFn: () => client.get<T>(path),
    enabled: !!path,
  })
}
export function errorText(error: unknown) {
  return error instanceof ClientError
    ? `${error.message} · ${error.code}`
    : String(error instanceof Error ? error.message : error)
}
export const Recovery = createContext<(() => void) | undefined>(undefined)
const RecoveryHint = lazy(() => import('./bots/RecoveryHint.tsx'))
export function useAction(message = errorText) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | ClientError>('')
  async function run(task: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await task()
    } catch (e) {
      setError(message === errorText && e instanceof ClientError ? e : message(e))
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, run, reset: () => setError('') }
}
export function Notice({ error, retry }: { error: unknown; retry?: () => void }) {
  const t = useText()
  const refresh = useContext(Recovery)
  if (!error) return null
  if (refresh && error instanceof ClientError)
    return (
      <div role="alert" className="w-error w-row wrap">
        {errorText(error)}
        <Suspense fallback={null}>
          <RecoveryHint error={error} refresh={retry ?? refresh} />
        </Suspense>
      </div>
    )
  return (
    <div className="w-error" role="alert">
      {errorText(error)}{' '}
      {retry && (
        <button type="button" className="w-btn" onClick={retry}>
          {t('重试', 'Retry')}
        </button>
      )}
    </div>
  )
}
export function Modal({
  title,
  children,
  close,
  kind = '',
  id,
}: {
  title: string
  children: ReactNode
  close: () => void
  kind?: string
  id?: string
}) {
  const t = useText()
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="w-overlay" />
        <Dialog.Content className={`w-dialog ${kind}`} data-testid={id} aria-describedby={undefined}>
          <div className="w-dialog-head">
            <Dialog.Title>{title}</Dialog.Title>
            <span className="w-grow" />
            <Dialog.Close
              aria-label={t('关闭', 'Close')}
              data-testid={id === 'issue-detail' ? 'detail-close' : undefined}
              className="w-icon"
            >
              <X size={18} />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
const colors = ['purple', 'blue', 'orange', 'green', 'pink', 'teal']
export function tone(s: string) {
  return colors[Array.from(s).reduce((a, c) => a + c.charCodeAt(0), 0) % colors.length]
}
export function actorLabel(actor: Member) {
  const name = actor.username ? `${actor.name} · @${actor.username}` : actor.name
  if (actor.type === 'bot') return `${name} · Bot`
  return name + (actor.type === 'agent' ? ' · Agent' : '')
}
export function Avatar({ actor, size = 23 }: { actor?: Actor | undefined; size?: number }) {
  const t = useText()
  return (
    <span
      title={actor ? actorLabel(actor) : t('未指派', 'Unassigned')}
      className={`w-avatar ${actor ? tone(actor.name) : 'unknown'} ${actor?.type}`}
      style={{ width: size, height: size, fontSize: size * 0.48 }}
    >
      {actor ? (
        actor.type !== 'human' ? (
          <Bot size={size * 0.71} />
        ) : (
          actor.name.slice(0, 1).toUpperCase()
        )
      ) : (
        <UserRound size={size * 0.6} />
      )}
    </span>
  )
}
export function ActorOptions({ actors }: { actors: Actor[] }) {
  return (
    <>
      {actors.map((a) => (
        <option
          key={a.id}
          value={a.id}
          disabled={a.status === 'suspended' || (a.type === 'bot' && a.role !== 'member')}
        >
          {actorLabel(a)}
        </option>
      ))}
    </>
  )
}
const names: Record<string, string> = {
  Backlog: '待规划',
  'To Do': '待处理',
  'In Progress': '进行中',
  'In Review': '评审中',
  Done: '已完成',
  Canceled: '已取消',
  Urgent: '紧急',
  High: '高',
  Medium: '中',
  Low: '低',
  None: '无',
  Task: '任务',
  Bug: '缺陷',
  Story: '故事',
  Epic: '史诗',
  Research: '调研',
  Improvement: '改进',
  planned: '已规划',
  active: '进行中',
  closed: '已关闭',
  running: '执行中',
  suspended: '已暂停',
  lost: '已失联',
  failed: '失败',
  succeeded: '成功',
  canceled: '已取消',
}
export function useLabel() {
  const t = useText()
  return (s: string) => t(names[s] ?? s, s)
}
export function Status({ value }: { value: string }) {
  const Glyph =
    {
      Backlog: CircleDashed,
      'To Do': Circle,
      'In Progress': CircleGauge,
      'In Review': CircleDot,
      Done: CircleCheck,
      Canceled: CircleX,
    }[value] ?? Circle
  return (
    <Glyph
      size={16}
      strokeWidth={2.4}
      color={
        { Done: '#26a574', 'In Review': '#9162db', 'In Progress': '#e6a325', 'To Do': '#7190ad' }[value] ?? '#9a9daf'
      }
    />
  )
}
export function TypeIcon({ type }: { type: string }) {
  const Glyph = { Bug, Story: Bookmark, Epic: Zap, Research: Microscope, Improvement: ChevronUp }[type] ?? SquareCheck
  return (
    <Glyph
      size={15}
      strokeWidth={2.4}
      color={{ Bug: '#e46161', Epic: '#9965d3', Story: '#33aa83' }[type] ?? '#508ce3'}
    />
  )
}
export function Priority({ value }: { value: string }) {
  const label = useLabel()
  return (
    <span className={'w-priority ' + value} title={label(value)}>
      {value === 'Urgent' ? (
        <AlertOctagon size={14} />
      ) : value === 'None' ? (
        <Minus size={13} />
      ) : (
        <span className="w-bars">
          <i />
          <i />
          <i />
        </span>
      )}
      {label(value)}
    </span>
  )
}
export const split = (s: string) =>
  s
    .split(/[,，\n]/)
    .map((x) => x.trim())
    .filter(Boolean)

export function useIssues(client: Client, scope: string | { assigneeId: string } | undefined, params = '') {
  const filter = typeof scope === 'object' ? `assigneeId=${encodeURIComponent(scope.assigneeId)}` : `projectId=${scope}`
  return useInfiniteQuery({
    queryKey: [client.workspace, 'issues', scope, params],
    initialPageParam: 0,
    enabled: !!scope,
    queryFn: ({ pageParam }) => client.get<Page<Issue>>(`/issues?${filter}&${params}&limit=500&offset=${pageParam}`),
    getNextPageParam: (last, _pages, offset) =>
      last.items.length && last.total > offset + last.items.length ? offset + last.items.length : undefined,
  })
}
