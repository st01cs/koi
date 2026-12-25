import { Check, Clock, Copy, FileText, Maximize2, Minimize2, Paperclip, Plus, Send, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Actor, Issue, Page, RecordItem, Run } from '../../../packages/sdk/index.ts'
import { AssignmentStatus } from './bots/AssignmentStatus.tsx'
import { type BotResult, botResults } from './bots/review.ts'
import { SubmissionReview } from './bots/SubmissionReview.tsx'
import { Content } from './content/Content.tsx'
import { Description, Editor } from './Editor.tsx'
import { Execution } from './Execution.tsx'
import { idempotencyKey } from './idempotency.ts'
import { issueTypes, priorities } from './model.ts'
import { ActorOptions, Avatar, Modal, Notice, split, useAction, useGet, useLabel, useScope, useText } from './ui.tsx'
import { SprintOptions } from './Work.tsx'

export function CreateIssue({ initial, close }: { initial: Partial<Issue>; close: () => void }) {
  const { client, project, actors, refresh, openIssue } = useScope(),
    t = useText(),
    label = useLabel(),
    a = useAction()
  const [description, set] = useState(''),
    [again, repeat] = useState(false),
    [count, inc] = useState(0)
  return (
    <Modal title={`${project.key} / ${t('新建工作项', 'New issue')}`} close={close} kind="w-create">
      <form
        className="w-stack"
        onSubmit={(e) => {
          e.preventDefault()
          const form = e.currentTarget,
            fields = Object.fromEntries(new FormData(form))
          void a.run(async () => {
            const i = await client.post<Issue>(
              '/issues',
              {
                ...initial,
                projectId: project.id,
                ...fields,
                assigneeId: fields.assigneeId || null,
                description,
                labels: split(String(fields.labels)),
              },
              idempotencyKey(),
            )
            refresh()
            if (again) {
              form.reset()
              set('')
              inc(count + 1)
              form.querySelector('input')?.focus()
            } else {
              close()
              openIssue(i.id)
            }
          })
        }}
      >
        <input
          className="w-title"
          name="title"
          data-testid="issue-title"
          autoFocus
          required
          placeholder={t('工作项标题', 'Issue title')}
        />
        <Editor key={count} value={description} onChange={set} />
        <div className="w-grid">
          <label>
            {t('类型', 'Type')}
            <select name="type">
              {issueTypes.map((x) => (
                <option key={x} value={x}>
                  {label(x)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('状态', 'Status')}
            <select name="status" defaultValue={initial.status ?? 'To Do'}>
              {project.statuses.map((x) => (
                <option key={x} value={x}>
                  {label(x)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('优先级', 'Priority')}
            <select name="priority" defaultValue="Medium">
              {priorities.map((x) => (
                <option key={x} value={x}>
                  {label(x)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('负责人', 'Assignee')}
            <select name="assigneeId" data-testid="create-assignee" defaultValue={initial.assigneeId ?? ''}>
              <option value="">{t('未指派', 'Unassigned')}</option>
              <ActorOptions actors={actors} />
            </select>
          </label>
        </div>
        <input name="labels" placeholder={t('标签，以逗号分隔', 'Comma-separated labels')} />
        <Notice error={a.error} />
        <div className="w-row">
          <label className="w-row">
            <input type="checkbox" checked={again} onChange={(e) => repeat(e.target.checked)} />
            {t('连续创建', 'Create another')}
            {count > 0 && ` · ${count}`}
          </label>
          <span className="w-grow" />
          <button type="button" className="w-btn" onClick={close}>
            {t('取消', 'Cancel')}
          </button>
          <button type="submit" data-testid="issue-submit" className="w-btn primary" disabled={a.busy}>
            {t('创建工作项', 'Create issue')}
          </button>
        </div>
      </form>
    </Modal>
  )
}
export function Detail() {
  const { client, loc, go } = useScope(),
    t = useText()
  const query = useGet<Issue>(client, `/issues/${encodeURIComponent(loc.issue)}`)
  const [full, expand] = useState(false)
  return (
    <Modal
      title={query.data?.key ?? t('工作项', 'Issue')}
      kind={'w-detail ' + (full ? 'full' : '')}
      id="issue-detail"
      close={() => go({ issue: '', record: '' })}
    >
      <button
        type="button"
        className="w-icon w-expand"
        title={t('切换全屏', 'Toggle full screen')}
        onClick={() => expand(!full)}
      >
        {full ? <Minimize2 /> : <Maximize2 />}
      </button>
      <Notice error={query.error} retry={query.refetch} />
      {query.data && !query.error && <IssueBody issue={query.data} />}
    </Modal>
  )
}
function IssueBody({ issue: i }: { issue: Issue }) {
  const { client, actors, project, refresh, openIssue, create, issues, go } = useScope(),
    t = useText(),
    label = useLabel(),
    a = useAction()
  const [copy, setCopy] = useState(false),
    [deleting, confirm] = useState('')
  const records = useGet<Page<RecordItem>>(client, `/records?issueId=${i.id}`),
    runs = useGet<Page<Run>>(client, `/runs?issueId=${i.id}`)
  const children = issues.filter((x) => x.parentId === i.id)
  const assignedBot = actors.find((a) => a.id === i.assigneeId && a.type === 'bot')
  async function patch(changes: Partial<Issue>) {
    try {
      await client.patch(`/issues/${i.id}`, { version: i.version, ...changes })
    } finally {
      refresh()
    }
  }
  const options = (xs: string[]) =>
    xs.map((x) => (
      <option key={x} value={x}>
        {label(x)}
      </option>
    ))
  return (
    <div className="w-stack">
      <div className="w-row w-small">
        {t('版本', 'Version')} {i.version} · {t('修订', 'Revision')} {i.revision}
        <span className="w-grow" />
        <button
          type="button"
          className="w-btn flat"
          onClick={() =>
            a.run(async () => {
              await navigator.clipboard.writeText(location.href)
              setCopy(true)
            })
          }
        >
          {copy ? <Check size={14} /> : <Copy size={14} />}
          {t('复制链接', 'Copy link')}
        </button>
      </div>
      <h1>{i.title}</h1>
      <Notice error={a.error} />
      <fieldset className="w-grid" disabled={a.busy}>
        <label>
          {t('状态', 'Status')}
          <select
            data-testid="issue-status"
            value={i.status}
            onChange={(e) => a.run(() => patch({ status: e.target.value }))}
          >
            {options([...new Set([...project.statuses, i.status])])}
          </select>
        </label>
        <label>
          {t('负责人', 'Assignee')}
          <select
            data-testid="issue-assignee"
            value={i.assigneeId ?? ''}
            onChange={(e) => a.run(() => patch({ assigneeId: e.target.value || null }))}
          >
            <option value="">{t('未指派', 'Unassigned')}</option>
            <ActorOptions actors={actors} />
          </select>
        </label>
        <label>
          {t('优先级', 'Priority')}
          <select value={i.priority} onChange={(e) => a.run(() => patch({ priority: e.target.value }))}>
            {options([...new Set([...priorities, i.priority])])}
          </select>
        </label>
        <label>
          {t('类型', 'Type')}
          <select value={i.type} onChange={(e) => a.run(() => patch({ type: e.target.value }))}>
            {options([...new Set([...issueTypes, i.type])])}
          </select>
        </label>
        <label>
          {t('迭代', 'Sprint')}
          <select value={i.sprintId ?? ''} onChange={(e) => a.run(() => patch({ sprintId: e.target.value || null }))}>
            <SprintOptions />
          </select>
        </label>
        <label>
          {t('父项', 'Parent')}
          <select value={i.parentId ?? ''} onChange={(e) => a.run(() => patch({ parentId: e.target.value || null }))}>
            <option value="">—</option>
            {issues
              .filter((x) => x.id !== i.id)
              .map((x) => (
                <option key={x.id} value={x.id}>
                  {x.key} {x.title}
                </option>
              ))}
          </select>
        </label>
      </fieldset>
      {assignedBot && (
        <p className="w-small" data-testid="issue-bot-assignment">
          {i.assignment === 'pending'
            ? t('待 Bot 接受。', 'Awaiting Bot acceptance.')
            : t(
                'Bot 已接受指派。执行进度请查看 Bot 的「交付」页。',
                'Accepted by the Bot. Check the Bot’s Delivery tab for progress.',
              )}
        </p>
      )}
      {client.version === 'v2' && assignedBot && (
        <button
          type="button"
          data-testid="issue-bot-profile"
          className="w-btn"
          onClick={() => go({ view: 'bots', bot: assignedBot.id, botTab: 'overview', issue: '', record: '' })}
        >
          {t('查看 Bot 与执行状态', 'View Bot and execution status')}
        </button>
      )}
      <EditDescription issue={i} />
      <div className="w-row">
        <h3>
          {t('子项', 'Children')} · {children.length}
        </h3>
        <button type="button" className="w-icon" onClick={() => create({ parentId: i.id })}>
          <Plus />
        </button>
      </div>
      {children.map((x) => (
        <button type="button" className="w-nav" key={x.id} onClick={() => openIssue(x.id)}>
          {x.key} {x.title}
        </button>
      ))}
      <Notice error={records.error || runs.error} retry={refresh} />
      <IssueActivity issue={i} runs={runs.data?.items ?? []} records={records.data?.items ?? []} />
      <div className="w-row">
        <button
          type="button"
          className="w-btn danger"
          onClick={() =>
            a.run(async () => {
              if (deleting) return confirm('')
              const preview = await client.post<{ confirmation: string; version: number }>(
                `/issues/${i.id}/delete-preview`,
              )
              if (preview.version !== i.version) {
                refresh()
                throw new Error(t('版本已更新，请检查后再删除', 'Issue changed. Check before deleting.'))
              }
              confirm(preview.confirmation)
            })
          }
        >
          <Trash2 size={14} />
          {t('删除工作项', 'Delete issue')}
        </button>
        {deleting && (
          <button
            type="button"
            className="w-btn danger"
            disabled={a.busy}
            onClick={() =>
              a.run(async () => {
                await client.delete(`/issues/${i.id}`, { version: i.version, confirmation: deleting })
                go({ issue: '' })
                refresh()
              })
            }
          >
            {t('确认删除，无法撤销', 'Confirm permanent deletion')}
          </button>
        )}
      </div>
    </div>
  )
}
function EditDescription({ issue: i }: { issue: Issue }) {
  const { client, issues, refresh } = useScope(),
    t = useText(),
    a = useAction()
  const [draft, set] = useState<Issue | null>(null)
  return draft ? (
    <form
      className="w-stack"
      onSubmit={(e) => {
        e.preventDefault()
        const form = new FormData(e.currentTarget)
        void a.run(async () => {
          const fields: unknown = JSON.parse(String(form.get('fields')))
          await client.patch(`/issues/${i.id}`, {
            title: form.get('title'),
            description: draft.description,
            version: draft.version,
            fields,
            criteria: String(form.get('criteria')).split('\n').filter(Boolean),
            labels: split(String(form.get('labels'))),
            blockedBy: form.getAll('blockedBy'),
          })
          refresh()
          set(null)
        })
      }}
    >
      <input name="title" required defaultValue={draft.title} />
      <Editor value={draft.description} onChange={(description) => set({ ...draft, description })} />
      <label>
        {t('验收标准，每行一条', 'Criteria, one per line')}
        <textarea name="criteria" defaultValue={draft.criteria.join('\n')} />
      </label>
      <label>
        {t('标签', 'Labels')}
        <input name="labels" defaultValue={draft.labels.join(', ')} />
      </label>
      <label>
        {t('前置依赖', 'Blocked by')}
        <select multiple name="blockedBy" defaultValue={draft.blockedBy}>
          {issues
            .filter((x) => x.id !== i.id)
            .map((x) => (
              <option value={x.id} key={x.id}>
                {x.key} {x.title}
              </option>
            ))}
          {draft.blockedBy
            .filter((id) => !issues.some((x) => x.id === id))
            .map((id) => (
              <option key={id}>{id}</option>
            ))}
        </select>
      </label>
      <label>
        {t('组件和自定义字段 · JSON', 'Component and fields · JSON')}
        <textarea name="fields" defaultValue={JSON.stringify(draft.fields, null, 2)} />
      </label>
      <Notice error={a.error} />
      <div className="w-row">
        <button type="submit" className="w-btn primary" disabled={a.busy}>
          {t('保存修改', 'Save')}
        </button>
        <button
          type="button"
          className="w-btn"
          onClick={() => {
            set(null)
            a.reset()
            refresh()
          }}
        >
          {t('取消', 'Cancel')}
        </button>
      </div>
    </form>
  ) : (
    <section>
      <div className="w-row">
        <h3>{t('描述', 'Description')}</h3>
        <button type="button" className="w-btn flat" data-testid="edit-issue" onClick={() => set(i)}>
          {t('编辑', 'Edit')}
        </button>
      </div>
      <Description
        doc={i.description ? i.descriptionDoc?.doc : undefined}
        value={i.description || t('暂无描述', 'No description')}
      />
      {!!i.criteria.length && <h3>{t('验收标准', 'Acceptance criteria')}</h3>}
      {i.criteria.map((x) => (
        <p key={x}>• {x}</p>
      ))}
      <div className="w-small">{i.labels.join(' · ')}</div>
      {!!i.blockedBy.length && (
        <p>
          {t('前置依赖', 'Blocked by')} {i.blockedBy.map((id) => issues.find((x) => x.id === id)?.key ?? id).join(', ')}
        </p>
      )}
      {!!Object.keys(i.fields).length && (
        <details>
          <summary>{t('自定义字段', 'Fields')}</summary>
          <pre>{JSON.stringify(i.fields, null, 2)}</pre>
        </details>
      )}
    </section>
  )
}
export function IssueActivity({ issue, runs, records }: { issue: Issue; runs: Run[]; records: RecordItem[] }) {
  const { client, actors } = useScope()
  const authors = new Map(actors.map((actor) => [actor.id, actor]))
  const { results, execution, rework } =
    client.version === 'v2'
      ? botResults(issue, records, authors)
      : { results: new Map<string, BotResult>(), execution: records, rework: false }
  return (
    <>
      <Execution issue={issue} runs={runs} records={execution} />
      <Discussion issue={issue} records={records} results={results} rework={rework} authors={authors} />
    </>
  )
}
function ThreadResult({ result, children }: { result: BotResult; children: React.ReactNode }) {
  const { id, data } = result.submission
  const { loc } = useScope()
  const target = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (loc.record === id) target.current?.scrollIntoView({ block: 'center' })
  }, [loc.record, id])
  const t = useText()
  const status = {
    open: t('待评审', 'Pending review'),
    approved: t('已批准', 'Approved'),
    changes: t('需修改', 'Changes requested'),
    superseded: t('已取代', 'Superseded'),
  }[String(data.status)]
  const references = new Set<string>()
  for (const list of [data.evidence, data.artifacts]) {
    if (!Array.isArray(list)) continue
    for (const item of list) if (typeof item === 'string' && item.trim()) references.add(item)
  }
  return (
    <div ref={target} data-testid={`record-${id}`}>
      <div className="w-row wrap w-result-meta">
        <strong>
          {t('Bot 工作结果', 'Bot result')} v{String(data.version)}
        </strong>
        <span>{status}</span>
      </div>
      {children}
      {typeof data.limitations === 'string' && data.limitations && (
        <div className="w-prose w-result-limits">
          <strong>{t('限制', 'Limitations')}</strong> {data.limitations}
        </div>
      )}
      {references.size > 0 && (
        <details>
          <summary>
            {t('证据与成果物', 'Evidence and artifacts')} · {references.size}
          </summary>
          {Array.from(references, (item) => (
            <div key={item}>{item}</div>
          ))}
        </details>
      )}
      <SubmissionReview result={result} references={references.size > 0} />
    </div>
  )
}
function Discussion({
  issue: i,
  records,
  results,
  rework,
  authors,
}: {
  issue: Issue
  records: RecordItem[]
  results: Map<string, BotResult>
  rework: boolean
  authors: Map<string, Actor>
}) {
  const { actors, client, refresh, sprints } = useScope(),
    t = useText(),
    a = useAction()
  const files = useAction()
  const composer = useRef<HTMLTextAreaElement>(null)
  const [body, set] = useState(''),
    [replyId, to] = useState('')
  const thread = new Map<string, { record: RecordItem; actor: Actor | undefined; text: string }>()
  for (const record of records) {
    if (record.issueId !== i.id) continue
    const actor = authors.get(record.actorId)
    const richSubmission =
      client.version === 'v2' &&
      record.kind === 'submission' &&
      (record.data.content || record.data.contentDeferred === true)
    if (record.kind !== 'comment' && !results.has(record.id) && !richSubmission) continue
    const text = record.kind === 'comment' ? record.data.body : record.data.summary
    thread.set(record.id, { record, actor, text: String(text ?? '') })
  }
  const references = records.filter(
    (record) => record.issueId === i.id && ['verification', 'submission'].includes(record.kind),
  )
  const entries = Array.from(thread.values()).reverse()
  if (client.version === 'v2') entries.sort((a, b) => Date.parse(a.record.createdAt) - Date.parse(b.record.createdAt))
  const reply = thread.get(replyId)
  const sprintName = (id: string | null) =>
    id ? String(sprints.find((s) => s.id === id)?.data.name ?? id) : t('待办清单', 'Backlog')
  const events = useGet<
    Page<{
      id: string
      data: { sprintMove?: { from: string | null; to: string | null } }
      action: string
      actorId: string
      managedActor?: string | null
      createdAt: string
    }>
  >(client, `/events?issueId=${i.id}`)
  async function upload(file: File) {
    const content = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(file)
    })
    await client.post('/files', {
      issueId: i.id,
      name: file.name,
      mime: file.type || 'application/octet-stream',
      content,
    })
    refresh()
  }
  async function download(r: RecordItem) {
    const bytes = await client.download(r.id)
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([bytes]))
    link.download = String(r.data.name)
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  return (
    <section className="w-stack">
      <div className="w-row">
        <h3>{t('讨论与附件', 'Comments & attachments')}</h3>
        <span className="w-grow" />
        <label className="w-btn">
          <Paperclip size={15} />
          {t('添加附件', 'Upload')}
          <input
            hidden
            type="file"
            disabled={files.busy}
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void files.run(() => upload(f))
              e.target.value = ''
            }}
          />
        </label>
      </div>
      <Notice error={files.error} />
      {records
        .filter((r) => r.kind === 'attachment')
        .map((r) => (
          <button type="button" className="w-nav" key={r.id} onClick={() => a.run(() => download(r))}>
            <Paperclip size={15} />
            {String(r.data.name)}
          </button>
        ))}
      {entries.map(({ record: r, actor, text }) => {
        const result = results.get(r.id)
        const content = (
          <Content
            content={r.data.content}
            client={client}
            deferred={r.data.contentDeferred === true}
            link={{ id: r.id, issue: i.id, space: client.workspace, project: i.projectId }}
            records={references}
            follow={(prompt) => {
              to(r.id)
              set((previous) => [previous, prompt].filter(Boolean).join('\n'))
              requestAnimationFrame(() => composer.current?.focus())
            }}
          >
            <div className="w-prose">{text}</div>
          </Content>
        )
        const parent = !result && typeof r.data.replyTo === 'string' ? thread.get(r.data.replyTo) : undefined
        return (
          <article
            key={r.id}
            className={result ? 'w-thread-result' : undefined}
            data-testid={result ? `thread-result-${r.id}` : undefined}
          >
            <div className={result ? 'w-row wrap' : 'w-row'}>
              <Avatar actor={actor} />
              {result ? (
                <strong className="w-grow">{actor?.name}</strong>
              ) : r.managedActor ? (
                `@${r.managedActor}`
              ) : (
                actor?.name
              )}
              <span className="w-small">{new Date(r.createdAt).toLocaleString()}</span>
              <button type="button" className="w-btn flat" onClick={() => to(r.id)}>
                {t('回复', 'Reply')}
              </button>
            </div>
            {parent && <blockquote>{parent.text}</blockquote>}
            {result ? <ThreadResult result={result}>{content}</ThreadResult> : content}
          </article>
        )
      })}
      <AssignmentStatus issue={i} rework={rework} />
      {reply && (
        <button type="button" className="w-btn" onClick={() => to('')}>
          × <span className="w-trunc">{reply.text.slice(0, 40)}</span>
        </button>
      )}
      <textarea
        rows={3}
        ref={composer}
        data-testid="comment-body"
        value={body}
        placeholder={t('添加评论…', 'Add a comment…')}
        onChange={(e) => set(e.target.value)}
      />
      <Notice error={a.error} />
      <div className="w-row">
        <select value="" onChange={(e) => set(body + '@' + e.target.value + ' ')}>
          <option value="" disabled>
            {t('@ 提及', '@ Mention')}
          </option>
          {actors.map((x) => (
            <option key={x.id}>{x.name}</option>
          ))}
        </select>
        <span className="w-grow" />
        <button
          type="button"
          data-testid="comment-submit"
          className="w-btn primary"
          disabled={a.busy || !body.trim()}
          onClick={() =>
            a.run(async () => {
              await client.post('/records', {
                issueId: i.id,
                kind: 'comment',
                data: {
                  body,
                  replyTo: reply?.record.id,
                  mentions: actors.filter((x) => body.includes('@' + x.name)).map((x) => x.id),
                },
              })
              refresh()
              set('')
              to('')
            })
          }
        >
          <Send size={14} />
          {t('发表评论', 'Comment')}
        </button>
      </div>
      <details>
        <summary>{t('活动时间线', 'Timeline')}</summary>
        <Notice error={events.error} />
        {events.data?.items.map((r) => (
          <p key={r.id}>
            {new Date(r.createdAt).toLocaleString()} ·{' '}
            {r.managedActor ? `@${r.managedActor}` : actors.find((x) => x.id === r.actorId)?.name} · {r.action}
            {r.data.sprintMove && (
              <>
                {' '}
                · {sprintName(r.data.sprintMove.from)} → {sprintName(r.data.sprintMove.to)}
              </>
            )}
          </p>
        ))}
      </details>
    </section>
  )
}
export function Docs() {
  const { client, loc, go, project } = useScope(),
    t = useText()
  const [q, set] = useState('')
  const docs = useGet<Page<RecordItem>>(client, '/records?kind=doc')
  const all = docs.data?.items.filter((d) => !d.projectId || d.projectId === project.id) ?? []
  const current = loc.doc === 'new' ? undefined : (all.find((d) => d.id === loc.doc) ?? all[0])
  return (
    <section className="w-docs">
      <div className="w-stack">
        <div className="w-row">
          <h1>{t('知识库', 'Docs')}</h1>
          <button
            type="button"
            className="w-icon"
            title={t('新建文档', 'New document')}
            onClick={() => go({ doc: 'new' })}
          >
            <Plus />
          </button>
        </div>
        <input placeholder={t('搜索文档', 'Search docs')} value={q} onChange={(e) => set(e.target.value)} />
        <Notice error={docs.error} />
        {all
          .filter((d) => `${d.data.title} ${d.data.body}`.toLowerCase().includes(q.toLowerCase()))
          .map((d) => (
            <button
              type="button"
              className={'w-nav ' + (current?.id === d.id ? 'active' : '')}
              key={d.id}
              onClick={() => go({ doc: d.id })}
            >
              <FileText size={14} />
              {String(d.data.title)}
            </button>
          ))}
      </div>
      {docs.data && <DocumentForm key={current?.id ?? 'new'} doc={current} />}
    </section>
  )
}
function DocumentForm({ doc }: { doc: RecordItem | undefined }) {
  const { client, project, refresh, go, issues } = useScope(),
    a = useAction(),
    t = useText()
  const [editedAt, setEditedAt] = useState(doc?.updatedAt)
  const [body, set] = useState(String(doc?.data.body ?? '')),
    [version, change] = useState('')
  const versions = useGet<Page<RecordItem>>(client, doc ? '/records?kind=doc_version' : '')
  useEffect(() => {
    if (!doc) change('')
  }, [doc])
  return (
    <form
      className="w-stack"
      onSubmit={(e) => {
        e.preventDefault()
        const { scope, ...fields } = Object.fromEntries(new FormData(e.currentTarget))
        void a.run(async () => {
          const data = { ...fields, body }
          const r = doc
            ? await client.patch<RecordItem>(`/records/${doc.id}`, { data, updatedAt: editedAt })
            : await client.post<RecordItem>('/records', {
                kind: 'doc',
                data,
                projectId: scope === 'project' ? project.id : null,
              })
          setEditedAt(r.updatedAt)
          refresh()
          go({ doc: r.id })
        })
      }}
    >
      <div className="w-row">
        <select name="scope" disabled={!!doc} defaultValue={doc && !doc.projectId ? 'workspace' : 'project'}>
          <option value="project">{t('项目', 'Project')}</option>
          <option value="workspace">{t('工作空间', 'Workspace')}</option>
        </select>
        <select name="kind" defaultValue={String(doc?.data.kind ?? 'spec')}>
          <option value="spec">{t('项目规范', 'Specification')}</option>
          <option value="reference">{t('外部参考', 'Reference')}</option>
        </select>
        <span className="w-grow" />
        <button type="submit" className="w-btn primary" disabled={a.busy}>
          {t('保存文档', 'Save')}
        </button>
      </div>
      <input
        className="w-title"
        required
        name="title"
        defaultValue={String(doc?.data.title ?? '')}
        placeholder={t('文档标题', 'Document title')}
      />
      <Editor key={version} value={body} onChange={set} />
      <select name="issueId" defaultValue={String(doc?.data.issueId ?? '')}>
        <option value="">{t('关联工作项', 'Link issue')}</option>
        {issues.map((i) => (
          <option key={i.id} value={i.id}>
            {i.key} {i.title}
          </option>
        ))}
      </select>
      <Notice error={a.error || versions.error} />
      {doc && (
        <details>
          <summary>
            <Clock size={14} /> {t('历史版本', 'History')}
          </summary>
          {versions.data?.items
            .filter((x) => x.data.docId === doc.id)
            .map((x) => (
              <details key={x.id}>
                <summary>
                  {new Date(x.createdAt).toLocaleString()} · {String(x.data.title)}
                </summary>
                <pre>{String(x.data.body)}</pre>
                <button
                  type="button"
                  className="w-btn"
                  onClick={() => {
                    set(String(x.data.body))
                    change(x.id)
                  }}
                >
                  {t('载入正文', 'Load body')}
                </button>
              </details>
            ))}
        </details>
      )}
    </form>
  )
}
