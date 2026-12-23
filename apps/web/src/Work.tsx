import { useState } from 'react'
import { DndContext, PointerSensor, useSensor, useSensors, useDraggable, useDroppable } from '@dnd-kit/core'
import {
  ArrowDownUp,
  SlidersHorizontal,
  Filter,
  Plus,
  ChevronDown,
  ChevronRight,
  Search,
  MessageSquare,
  Paperclip,
  Link2,
  Activity,
  ArrowUp,
  ArrowDown,
  X,
  CalendarDays,
} from 'lucide-react'
import type { Issue, RecordItem, Page, Run } from '../../../packages/sdk/index.ts'
import { clearFilters, filters, priorities, issueQuery, treeRows, issueTypes } from './model.ts'
import {
  useScope,
  Avatar,
  Status,
  Priority,
  TypeIcon,
  ActorOptions,
  Notice,
  useAction,
  useLabel,
  useText,
  useGet,
  useIssues,
  tone,
  Modal,
} from './ui.tsx'

export function Work() {
  const { loc, go, issues, actor, client, project, refresh, actors } = useScope(),
    t = useText(),
    label = useLabel(),
    a = useAction()
  const [filter, show] = useState(false),
    [name, setName] = useState(''),
    [shared, share] = useState(false),
    [dense, compact] = useState(false)
  const saved = useGet<Page<RecordItem>>(client, `/records?kind=filter&projectId=${project.id}`)
  const mine = loc.view === 'mine'
  const results = useIssues(client, project.id, issueQuery(loc, mine ? actor.id : undefined))
  const items = results.data?.pages.flatMap((p) => p.items) ?? []
  const total = results.data?.pages[0]?.total ?? 0
  const active = Object.entries(clearFilters).filter(([k, v]) => Reflect.get(loc, k) !== v).length
  const statuses = [...new Set([...project.statuses, ...issues.map((i) => i.status), ...items.map((i) => i.status)])]
  const controls = {
    status: [t('状态', 'Status'), statuses],
    priority: [t('优先级', 'Priority'), priorities],
    type: [t('类型', 'Type'), [...new Set([...issueTypes, ...issues.map((i) => i.type)])]],
  } as const
  return (
    <>
      <div className="w-toolbar w-row">
        <button
          type="button"
          className={'w-btn ' + (filter || active ? 'tinted' : '')}
          onClick={() => show(!filter)}
          data-testid="filters"
        >
          <Filter size={14} />
          {t('筛选', 'Filter')}
          {!!active && <b>{active}</b>}
        </button>
        <div className="w-inline w-row">
          <Search size={15} />
          <input
            aria-label={t('筛选工作项', 'Find issues')}
            placeholder={t('查找工作项…', 'Find issues…')}
            value={loc.q}
            onChange={(e) => go({ q: e.target.value }, true)}
          />
          {loc.q && (
            <button type="button" className="w-icon" onClick={() => go({ q: '' })}>
              <X size={14} />
            </button>
          )}
        </div>
        <span className="w-grow" />
        <div className="w-small">
          {results.isPending ? '…' : total} {t('个工作项', 'issues')}
          {results.hasNextPage && (
            <button
              className="w-btn flat"
              type="button"
              disabled={results.isFetching}
              onClick={() => results.fetchNextPage()}
            >
              {t('加载更多', 'Load more')} · {items.length}/{total}
            </button>
          )}
        </div>
        <label className="w-btn flat">
          <ArrowDownUp size={15} />
          <select
            aria-label={t('排序', 'Sort')}
            value={loc.sort}
            onChange={(e) => go({ sort: filters.shape.sort.parse(e.target.value) })}
          >
            <option value="rank">{t('手动排序', 'Manual')}</option>
            <option value="priority">{t('优先级', 'Priority')}</option>
            <option value="recent">{t('最近更新', 'Updated')}</option>
          </select>
        </label>
        <button
          type="button"
          className={'w-btn ' + (dense ? 'tinted' : '')}
          onClick={() => compact(!dense)}
          title={t('切换紧凑显示', 'Toggle density')}
        >
          <SlidersHorizontal size={15} />
          {t('显示', 'Display')}
        </button>
      </div>
      {filter && (
        <div className="w-filter w-row">
          {Object.entries(controls).map(([k, [caption, options]]) => (
            <select
              key={k}
              aria-label={caption}
              value={Reflect.get(loc, k)}
              onChange={(e) => go({ [k]: e.target.value })}
            >
              <option value="">{caption}</option>
              {options.map((x) => (
                <option key={x} value={x}>
                  {label(x)}
                </option>
              ))}
            </select>
          ))}
          <input
            list="labels"
            aria-label={t('标签', 'Label')}
            placeholder={t('标签', 'Label')}
            value={loc.label}
            onChange={(e) => go({ label: e.target.value }, true)}
          />
          <datalist id="labels">
            {[...new Set(issues.flatMap((i) => i.labels))].map((l) => (
              <option key={l} value={l} />
            ))}
          </datalist>
          {!mine && (
            <select
              value={loc.assignee}
              aria-label={t('负责人', 'Assignee')}
              onChange={(e) => go({ assignee: e.target.value })}
            >
              <option value="">{t('负责人', 'Assignee')}</option>
              <option value="none">{t('未指派', 'Unassigned')}</option>
              <ActorOptions actors={actors} />
            </select>
          )}
          <button type="button" className="w-btn" onClick={() => go(clearFilters)}>
            {t('重置', 'Reset')}
          </button>
          <select
            value=""
            aria-label={t('筛选器', 'Filters')}
            onChange={(e) => go(filters.parse(saved.data?.items.find((i) => i.id === e.target.value)?.data))}
          >
            <option value="" disabled>
              {t('已保存', 'Saved')}
            </option>
            {saved.data?.items.map((r) => (
              <option key={r.id} value={r.id}>
                {String(r.data.name)}
              </option>
            ))}
          </select>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('筛选器名称', 'Filter name')} />
          <label className="w-row">
            <input type="checkbox" checked={shared} onChange={(e) => share(e.target.checked)} />
            {t('共享到项目', 'Share with project')}
          </label>
          <button
            type="button"
            className="w-btn"
            disabled={!name.trim() || a.busy}
            onClick={() =>
              a.run(async () => {
                await client.post('/records', {
                  kind: 'filter',
                  projectId: project.id,
                  data: { ...filters.parse(loc), name, shared },
                })
                refresh()
                setName('')
                share(false)
              })
            }
          >
            {t('保存', 'Save')}
          </button>
        </div>
      )}
      <Notice error={a.error || saved.error || results.error} />
      <section className={'w-content ' + (dense ? 'dense' : '')}>
        {loc.view === 'board' ? (
          <Board items={items} statuses={statuses} />
        ) : loc.view === 'sprint' ? (
          <Sprints items={items} />
        ) : (
          <Table items={items} />
        )}
      </section>
    </>
  )
}
function Board({ items, statuses }: { items: Issue[]; statuses: string[] }) {
  const { client, project, refresh, loc } = useScope(),
    a = useAction()
  const records = useGet<Page<RecordItem>>(client, `/records?projectId=${project.id}`)
  const runs = useGet<Page<Run>>(client, '/runs')
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))
  const columns = statuses.filter((s) =>
    loc.status ? s === loc.status : !['Backlog', 'Canceled'].includes(s) || items.some((i) => i.status === s),
  )
  return (
    <>
      <Notice error={a.error} retry={a.reset} />
      <DndContext
        sensors={sensors}
        onDragEnd={({ active, over }) => {
          const i = items.find((i) => i.id === active.id)
          if (!i || !over) return
          const status = String(over.id)
          const lane = items.filter((card) => card.status === status && card.id !== i.id)
          const rect = active.rect.current.translated
          const center = rect ? rect.top + rect.height / 2 : Infinity
          const target = lane.findIndex((card) => {
            const box = document.querySelector(`[data-testid="issue-${card.key}"]`)?.getBoundingClientRect()
            return box && center < box.top + box.height / 2
          })
          const n = target < 0 ? lane.length : target
          const before = lane[n - 1]?.rank,
            after = lane[n]?.rank
          const rank = before == null ? (after ?? i.rank) - 1024 : after == null ? before + 1024 : (before + after) / 2
          if (status === i.status && (loc.sort !== 'rank' || lane.filter((card) => card.rank < i.rank).length === n))
            return
          void a.run(async () => {
            try {
              await client.patch(`/issues/${i.id}`, { status, rank, version: i.version })
            } finally {
              refresh()
            }
          })
        }}
      >
        <div className="w-board">
          {columns.map((s) => (
            <Lane key={s} status={s}>
              {items
                .filter((i) => i.status === s)
                .map((i) => (
                  <Card
                    key={i.id}
                    issue={i}
                    records={records.data?.items.filter((r) => r.issueId === i.id) ?? []}
                    running={!!runs.data?.items.some((r) => r.issueId === i.id && r.status === 'running')}
                  />
                ))}
            </Lane>
          ))}
        </div>
      </DndContext>
    </>
  )
}
function Lane({ status, children }: { status: string; children: React.ReactNode[] }) {
  const { create } = useScope(),
    { setNodeRef, isOver } = useDroppable({ id: status }),
    label = useLabel(),
    t = useText()
  return (
    <section ref={setNodeRef} className={'w-lane ' + (isOver ? 'over' : '')} data-testid={`lane-${status}`}>
      <div className="w-row w-lane-title">
        <Status value={status} />
        {label(status)}
        <span>{children.length}</span>
        <div className="w-grow" />
        <button
          type="button"
          className="w-icon"
          onClick={() => create({ status })}
          title={t('添加工作项', 'Add issue')}
        >
          <Plus size={16} />
        </button>
      </div>
      {children}
      <button type="button" className="w-add" onClick={() => create({ status })}>
        <Plus size={15} />
        {t('添加工作项', 'Add issue')}
      </button>
    </section>
  )
}
function Card({ issue: i, records, running }: { issue: Issue; records: RecordItem[]; running: boolean }) {
  const { actors, openIssue } = useScope(),
    t = useText(),
    a = actors.find((a) => a.id === i.assigneeId)
  const { setNodeRef, listeners, isDragging, transform } = useDraggable({ id: i.id })
  const comments = records.filter((r) => r.kind === 'comment').length,
    files = records.filter((r) => r.kind === 'attachment').length
  return (
    <button
      data-testid={`issue-${i.key}`}
      data-work
      className={'w-card ' + (isDragging ? 'dragging' : '')}
      ref={setNodeRef}
      {...listeners}
      style={transform ? { transform: `translate(${transform.x}px,${transform.y}px)` } : undefined}
      onClick={() => openIssue(i.id)}
    >
      <span className="w-row w-meta">
        <TypeIcon type={i.type} />
        {i.key}
        <span className="w-grow" />
        <Priority value={i.priority} />
      </span>
      <strong>{i.title}</strong>
      {!!i.labels.length && (
        <span className="w-tags">
          {i.labels.slice(0, 3).map((tag) => (
            <span key={tag} className={tone(tag)}>
              {tag}
            </span>
          ))}
          {i.labels.length > 3 && `+${i.labels.length - 3}`}
        </span>
      )}
      <span className="w-row w-card-foot">
        <Avatar actor={a} />
        <span className="w-trunc">{a?.name ?? t('未指派', 'Unassigned')}</span>
        {running && <Activity size={14} color="#21ab79" />}
        <span className="w-grow" />
        {!!i.blockedBy.length && (
          <>
            <Link2 size={13} />
            {i.blockedBy.length}
          </>
        )}
        {!!files && (
          <>
            <Paperclip size={13} />
            {files}
          </>
        )}
        {!!comments && (
          <>
            <MessageSquare size={13} />
            {comments}
          </>
        )}
        {typeof i.fields.dueDate === 'string' && (
          <>
            <CalendarDays size={13} />
            {i.fields.dueDate.slice(5, 10)}
          </>
        )}
      </span>
    </button>
  )
}
function Table({ items }: { items: Issue[] }) {
  const { actors, actor, loc, go, openIssue, client, refresh } = useScope(),
    a = useAction(),
    t = useText(),
    label = useLabel()
  const [collapsed, toggle] = useState(new Set<string>()),
    [picked, pick] = useState<string[]>([]),
    [priority, setPriority] = useState('High'),
    [preview, show] = useState(''),
    [confirmation, setConfirmation] = useState('')
  const tree = loc.view === 'tree',
    mine = loc.view === 'mine'
  const selected = items.filter((i) => picked.includes(i.id)).map((i) => i.id)
  const groups = Object.groupBy(items, (i) =>
    mine
      ? i.assignment === 'pending'
        ? t('待接受', 'Pending')
        : i.status
      : loc.group === 'none' || tree
        ? ''
        : i[loc.group],
  )
  async function bulk(dryRun: boolean) {
    const result = await client.post<{ items: Issue[]; confirmation: string }>('/issues/bulk', {
      ids: selected,
      changes: { priority },
      dryRun,
      confirmation,
    })
    if (dryRun) {
      setConfirmation(result.confirmation)
      show(result.items.map((i) => `${i.key}   ${i.title} → ${label(i.priority)}`).join('\n'))
    } else {
      pick([])
      show('')
      refresh()
    }
  }
  return (
    <div className="w-table">
      <div className="w-row w-subhead">
        <input
          type="checkbox"
          aria-label={t('全选', 'Select all')}
          checked={!!items.length && selected.length === items.length}
          onChange={(e) => pick(e.target.checked ? items.map((i) => i.id) : [])}
        />
        {mine && (
          <>
            <Avatar actor={actor} />
            {actor.name}
          </>
        )}
        {!tree && !mine && (
          <select
            aria-label={t('分组', 'Grouping')}
            value={loc.group}
            onChange={(e) => go({ group: filters.shape.group.parse(e.target.value) })}
          >
            <option value="none">{t('不分组', 'No grouping')}</option>
            <option value="status">{t('按状态', 'Status')}</option>
            <option value="priority">{t('按优先级', 'Priority')}</option>
            <option value="type">{t('按类型', 'Type')}</option>
          </select>
        )}
        <select
          aria-label={t('显示字段', 'Display field')}
          value={loc.column}
          onChange={(e) => go({ column: filters.shape.column.parse(e.target.value) })}
        >
          <option value="none">{t('显示字段', 'Display field')}</option>
          <option value="component">{t('组件', 'Component')}</option>
          <option value="dueDate">{t('到期日', 'Due date')}</option>
          <option value="labels">{t('标签', 'Labels')}</option>
        </select>
        {!!selected.length && (
          <>
            <span>{selected.length}</span>
            <select value={priority} onChange={(e) => setPriority(e.target.value)}>
              {priorities.map((p) => (
                <option value={p} key={p}>
                  {label(p)}
                </option>
              ))}
            </select>
            <button type="button" className="w-btn" disabled={a.busy} onClick={() => a.run(() => bulk(true))}>
              {t('批量修改优先级 · 预览', 'Preview priority update')}
            </button>
          </>
        )}
      </div>
      {!preview && <Notice error={a.error} />}
      {preview && (
        <Modal title={t('批量修改预览', 'Bulk preview')} close={() => show('')}>
          <pre>{preview}</pre>
          <Notice error={a.error} />
          <button type="button" disabled={a.busy} className="w-btn primary" onClick={() => a.run(() => bulk(false))}>
            {t('确认修改', 'Apply')}
          </button>
        </Modal>
      )}
      {!items.length && <div className="w-empty">{t('没有匹配的工作项', 'No matching issues')}</div>}
      {Object.entries(groups).map(([g, rows]) => (
        <section key={g}>
          {g && (
            <h3>
              {label(g)} · {rows?.length}
            </h3>
          )}
          {treeRows(
            (rows ?? []).map((i) => (tree ? i : { ...i, parentId: null })),
            collapsed,
          ).map(({ issue: i, depth, hasChildren }) => (
            <div key={i.id} className="w-row w-table-row" style={{ paddingLeft: 20 + depth * 18 }}>
              <input
                type="checkbox"
                checked={selected.includes(i.id)}
                aria-label={i.key}
                onChange={(e) => pick(e.target.checked ? [...picked, i.id] : picked.filter((x) => x !== i.id))}
              />
              {hasChildren && (
                <button
                  type="button"
                  className="w-icon"
                  onClick={() => {
                    const s = new Set(collapsed)
                    if (s.has(i.id)) s.delete(i.id)
                    else s.add(i.id)
                    toggle(s)
                  }}
                >
                  {collapsed.has(i.id) ? <ChevronRight /> : <ChevronDown />}
                </button>
              )}
              <button
                type="button"
                data-work
                className="w-row w-grow"
                data-testid={`issue-${i.key}`}
                onClick={() => openIssue(i.id)}
              >
                <TypeIcon type={i.type} />
                <span className="w-key">{i.key}</span>
                <span className="w-trunc">{i.title}</span>
              </button>
              {loc.column !== 'none' && (
                <span className="w-trunc w-small" style={{ maxWidth: 160 }}>
                  {loc.column === 'labels' ? i.labels.join(', ') : String(i.fields[loc.column] ?? '—')}
                </span>
              )}
              <Priority value={i.priority} />
              <span className="w-row w-state">
                <Status value={i.status} />
                {label(i.status)}
              </span>
              <Avatar actor={actors.find((x) => x.id === i.assigneeId)} />
            </div>
          ))}
        </section>
      ))}
    </div>
  )
}
export function SprintOptions() {
  const { sprints } = useScope(),
    t = useText()
  return (
    <>
      <option value="">{t('待办清单', 'Backlog')}</option>
      {sprints.map((s) => (
        <option key={s.id} value={s.id} disabled={s.data.status === 'closed'}>
          {String(s.data.name)}
        </option>
      ))}
    </>
  )
}
function Sprints({ items }: { items: Issue[] }) {
  const { sprints, client, refresh, project, openIssue } = useScope(),
    a = useAction(),
    t = useText(),
    label = useLabel()
  const [name, set] = useState(''),
    [next, move] = useState<Record<string, string>>({})
  function patch(i: Issue, body: Partial<Issue>) {
    void a.run(async () => {
      await client.patch(`/issues/${i.id}`, { version: i.version, ...body })
      refresh()
    })
  }
  return (
    <div className="w-planner">
      <form
        className="w-row"
        onSubmit={(e) => {
          e.preventDefault()
          void a.run(async () => {
            await client.post('/records', {
              kind: 'sprint',
              projectId: project.id,
              data: { name, status: 'planned' },
            })
            set('')
            refresh()
          })
        }}
      >
        <input required value={name} onChange={(e) => set(e.target.value)} placeholder={t('迭代名称', 'Sprint name')} />
        <button type="submit" disabled={a.busy} className="w-btn">
          <Plus size={15} />
          {t('创建迭代', 'New sprint')}
        </button>
      </form>
      <Notice error={a.error} />
      {[...sprints, null].map((s) => {
        const rows = items.filter((i) => i.sprintId === (s?.id ?? null))
        return (
          <section key={s?.id ?? 'backlog'}>
            <div className="w-subhead w-row">
              <strong>{s ? String(s.data.name) : t('待办清单', 'Backlog')}</strong>
              {rows.length}
              <span className="w-grow" />
              {s && (
                <>
                  {label(String(s.data.status))}
                  {s.data.status === 'active' && (
                    <select
                      aria-label={t('未完成项移至', 'Move unfinished issues to')}
                      value={next[s.id] ?? ''}
                      onChange={(e) => move({ ...next, [s.id]: e.target.value })}
                    >
                      <option value="">{t('未完成项退回待办', 'Return to backlog')}</option>
                      {sprints
                        .filter((o) => o.id !== s.id && o.data.status !== 'closed')
                        .map((o) => (
                          <option key={o.id} value={o.id}>
                            {t('移至', 'Move to')} {String(o.data.name)}
                          </option>
                        ))}
                    </select>
                  )}
                  {s.data.status !== 'closed' && (
                    <button
                      type="button"
                      className="w-btn"
                      disabled={a.busy}
                      onClick={() =>
                        a.run(async () => {
                          await client.patch(`/records/${s.id}`, {
                            updatedAt: s.updatedAt,
                            data:
                              s.data.status === 'active'
                                ? { status: 'closed', nextSprintId: next[s.id] || null }
                                : { status: 'active' },
                          })
                          refresh()
                        })
                      }
                    >
                      {s.data.status === 'active' ? t('关闭迭代', 'Close sprint') : t('开始迭代', 'Start sprint')}
                    </button>
                  )}
                </>
              )}
            </div>
            {rows.map((i, n) => (
              <div className="w-row w-table-row" key={i.id}>
                <button type="button" data-work className="w-grow w-row" onClick={() => openIssue(i.id)}>
                  <Status value={i.status} />
                  {i.key}
                  <span className="w-trunc">{i.title}</span>
                </button>
                {([-1, 1] as const).map((d) => {
                  const near = rows[n + d],
                    far = rows[n + 2 * d]
                  return (
                    <button
                      type="button"
                      key={d}
                      disabled={!near || a.busy}
                      className="w-icon"
                      onClick={() => near && patch(i, { rank: far ? (near.rank + far.rank) / 2 : near.rank + d })}
                    >
                      {d < 0 ? <ArrowUp /> : <ArrowDown />}
                    </button>
                  )
                })}
                <select
                  aria-label={i.key}
                  value={i.sprintId ?? ''}
                  onChange={(e) => patch(i, { sprintId: e.target.value || null })}
                >
                  <SprintOptions />
                </select>
              </div>
            ))}
          </section>
        )
      })}
    </div>
  )
}
