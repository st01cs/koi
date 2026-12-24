import { useInfiniteQuery } from '@tanstack/react-query'
import { ChevronRight, Plus } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import type { Client, Issue, Page, Pending, Project } from '../../../../packages/sdk/index.ts'
import { actorLabel, Notice, type Scope, Status, useIssues, useLabel, useText } from '../ui.tsx'
import { Guide, type GuideProps } from './Guide.tsx'
import './bots.css'
import './entry.css'

export function usePending(client: Client, actorId: string) {
  return useInfiniteQuery({
    queryKey: [client.workspace, actorId, '/pending'],
    enabled: client.version === 'v2',
    initialPageParam: 0,
    queryFn: ({ pageParam }) => client.get<Page<Pending>>(pageParam ? `/pending?offset=${pageParam}` : '/pending'),
    getNextPageParam: (last, _pages, offset) =>
      last.items.length && offset + last.items.length < last.total ? offset + last.items.length : undefined,
    select: ({ pages }) => ({ items: pages.flatMap((page) => page.items), total: pages[0]?.total ?? 0 }),
  })
}

type Queue = Pick<Scope, 'actors' | 'go'> & {
  projects: Project[]
  pending: ReturnType<typeof usePending>
}
const kinds: Record<string, [string, string]> = {
  decision: ['决策', 'Decision'],
  review: ['交付评审', 'Review'],
  tool_request: ['工具权限', 'Tool access'],
  blocker: ['求助', 'Blocker'],
  assignment: ['待接受', 'Assignment'],
  handoff: ['交接', 'Handoff'],
  approval: ['权限审批', 'Approval'],
  home: ['文件审批', 'Home'],
  memory: ['记忆审批', 'Memory'],
  skill: ['技能审批', 'Skill'],
}
const priority = new Set(['decision', 'review', 'tool_request', 'blocker'])
const targetTabs: Record<string, string> = { home: 'home', memory: 'memory', skill: 'memory', tool_request: 'delivery' }
export function pendingTarget(item: Pending) {
  const botTab = targetTabs[item.kind]
  const project = item.projectId ?? ''
  if (botTab && item.botId) return { view: 'bots' as const, bot: item.botId, botTab, project, issue: '', record: '' }
  const issue = item.issueId ?? (item.kind === 'assignment' ? item.id : '')
  return issue ? { issue, project, record: item.id } : undefined
}

export function PendingList({ pending, actors, projects, go, filter = '' }: Queue & { filter?: string }) {
  const t = useText()
  const labels: Record<string, string> = {
    pending: '待处理',
    open: '待处理',
    READ_ONLY: '只读',
    accept: '接受',
    decline: '拒绝',
    approve: '批准',
    reject: '拒绝',
    changes: '请求修改',
    resolve: '处理',
    confirm: '确认',
    archive: '归档',
    once: '仅一次',
    run: '本次执行',
    deny: '拒绝',
  }
  const label = (id: string) => t(labels[id] ?? id, id)
  if (pending.error) return <Notice error={pending.error} retry={pending.refetch} />
  if (!pending.data) return <p role="status">…</p>
  const items = pending.data.items
    .filter((item) => !filter || item.projectId === filter)
    .sort((a, b) => Number(priority.has(b.kind)) - Number(priority.has(a.kind)))
  const name = (id: string) => {
    const a = actors.find((a) => a.id === id)
    return a ? actorLabel(a) : id.slice(0, 8)
  }
  return (
    <section className="w-stack e-queue" data-testid="pending-list">
      <h2>
        {t('待处理', 'Pending')} · {items.length}
      </h2>
      {!items.length && <p className="w-small">{t('暂无待处理事项。', 'Nothing pending.')}</p>}
      {items.map((item) => {
        const kind = kinds[item.kind]
        const target = pendingTarget(item)
        const key = projects.find((p) => p.id === item.projectId)?.key
        return (
          <button
            type="button"
            className="e-row"
            key={`${item.kind}:${item.id}`}
            data-testid={`pending-${item.id}`}
            data-kind={item.kind}
            disabled={!target}
            onClick={() => target && go(target)}
          >
            <span className="e-kind">{kind ? t(...kind) : item.kind}</span>
            <span className="w-stack w-grow">
              <strong>{item.title}</strong>
              <small>
                {[
                  key,
                  `${name(item.actorId)} → ${name(item.ownerId)}`,
                  label(item.status),
                  item.risk,
                  item.expiresAt && new Date(item.expiresAt).toLocaleString(),
                  item.reason && label(item.reason),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
              {!!item.actions.length && <small>{item.actions.map(label).join(' / ')}</small>}
            </span>
            {target && <ChevronRight size={16} />}
          </button>
        )
      })}
      {pending.hasNextPage && (
        <button
          type="button"
          className="w-btn"
          disabled={pending.isFetchingNextPage}
          onClick={() => pending.fetchNextPage()}
        >
          {t('加载更多待处理事项', 'Load more requests')}
        </button>
      )}
    </section>
  )
}

function group(issue: Issue, soon: string) {
  if (['Done', 'Canceled'].includes(issue.status)) return 'closed'
  if (issue.assignment === 'pending') return 'accept'
  if (issue.blockedBy.length) return 'blocked'
  const due = issue.fields.dueDate
  if (typeof due === 'string' && due && due.slice(0, 10) <= soon) return 'due'
  if (['In Progress', 'In Review'].includes(issue.status)) return 'active'
  return 'other'
}

type Props = Queue & GuideProps & Pick<Scope, 'create'> & { children?: ReactNode }
export default function MyWork(props: Props) {
  const { client, actor, projects, go, create } = props
  const t = useText(),
    label = useLabel()
  const [filter, select] = useState('')
  const project = projects.find((p) => p.id === filter)
  const params = new URLSearchParams({ sort: 'updatedAt', order: 'desc' })
  if (project) params.set('projectId', project.id)
  const result = useIssues(client, { assigneeId: actor.id }, params.toString())
  const issues = result.data?.pages.flatMap((page) => page.items) ?? []
  const soon = new Date()
  soon.setDate(soon.getDate() + 7)
  const cutoff = soon.toLocaleDateString('sv-SE')
  const groups = Object.groupBy(issues, (issue) => group(issue, cutoff))
  const titles = {
    accept: t('待接受', 'Awaiting acceptance'),
    active: t('进行中', 'In progress'),
    due: t('已到期或七天内到期', 'Overdue or due within a week'),
    blocked: t('阻塞', 'Blocked'),
    other: t('其他工作', 'Other work'),
    closed: t('已结束', 'Closed'),
  }
  return (
    <section className="b-center" data-testid="my-work">
      <div className="b-wrap w-stack">
        <div className="w-row wrap">
          <h1 className="w-grow">{t('我的工作', 'My work')}</h1>
          <select
            className="e-filter"
            data-testid="mine-project"
            aria-label={t('筛选项目', 'Filter by project')}
            value={project?.id ?? ''}
            onChange={(e) => {
              select(e.target.value)
              go({ view: 'mine', project: e.target.value })
            }}
          >
            <option value="">{t('全部项目', 'All projects')}</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          {projects.length > 0 && actor.role !== 'viewer' && (
            <button type="button" className="w-btn primary" data-testid="create-issue" onClick={() => create()}>
              <Plus size={16} />
              {t('新建工作项', 'New issue')}
            </button>
          )}
        </div>
        <PendingList {...props} filter={project?.id ?? ''} />
        <Guide {...props} />
        {props.children}
        <Notice error={result.error} retry={result.refetch} />
        {result.isPending && <p role="status">…</p>}
        {result.isSuccess && !issues.length && (
          <p className="w-empty">{t('没有指派给你的工作项。', 'No issues assigned to you.')}</p>
        )}
        {result.isSuccess &&
          (Object.keys(titles) as (keyof typeof titles)[]).map((id) => {
            const rows = groups[id]
            if (!rows) return null
            return (
              <section className="e-group" key={id} data-testid={`mine-${id}`}>
                <h2>
                  {titles[id]} · {rows.length}
                </h2>
                {rows.map((issue) => (
                  <button
                    type="button"
                    className="e-row"
                    key={issue.id}
                    data-work
                    data-testid={`mine-issue-${issue.id}`}
                    onClick={() => go({ view: 'mine', project: issue.projectId, issue: issue.id, record: '' })}
                  >
                    <Status value={issue.status} />
                    <span className="w-small">{issue.key}</span>
                    <strong className="w-grow">{issue.title}</strong>
                    <small>
                      {label(issue.status)}
                      {typeof issue.fields.dueDate === 'string' && ` · ${issue.fields.dueDate}`}
                    </small>
                  </button>
                ))}
              </section>
            )
          })}
        {result.hasNextPage && (
          <button
            type="button"
            className="w-btn"
            disabled={result.isFetchingNextPage}
            onClick={() => result.fetchNextPage()}
          >
            {t('加载更多', 'Load more')}
          </button>
        )}
      </div>
    </section>
  )
}
