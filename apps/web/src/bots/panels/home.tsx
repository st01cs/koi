import { idempotencyKey } from '../../idempotency.ts'
import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Description } from '../../Editor.tsx'
import { Notice, useAction } from '../../ui.tsx'
import type { BotPanel, BotPanelProps } from '../panel.ts'
import {
  homeAccess,
  unsafeHomeText,
  type Home,
  type HomeFile,
  type HomeResult,
} from '../../../../../packages/operations/home.ts'

type Draft = { content: string; baseVersion: number }

function difference(before: string, after: string) {
  const a = before.split('\n'),
    b = after.split('\n')
  let first = 0
  while (first < a.length && a[first] === b[first]) first++
  while (a.length > first && b.length > first && a.at(-1) === b.at(-1)) {
    a.pop()
    b.pop()
  }
  return (
    <pre style={{ whiteSpace: 'pre-wrap', maxHeight: 240, overflow: 'auto' }}>
      <del>
        {a
          .slice(first)
          .map((s, i) => `− ${first + i + 1}  ${s}\n`)
          .join('')}
      </del>
      <ins>
        {b
          .slice(first)
          .map((s, i) => `+ ${first + i + 1}  ${s}\n`)
          .join('')}
      </ins>
    </pre>
  )
}

function download(path: string, content: string) {
  const a = document.createElement('a')
  a.download = path.split('/').at(-1)!
  a.href = URL.createObjectURL(new Blob([content], { type: 'text/markdown' }))
  a.click()
  URL.revokeObjectURL(a.href)
}

function Panel(props: BotPanelProps) {
  const { client, bot, actor, t, canManage } = props
  if (!canManage && actor.id !== bot.id)
    return (
      <p className="b-note">
        {t('仅维护者、管理员和 Bot 本人可访问文件。', 'Files are limited to managers and the Bot itself.')}
      </p>
    )
  return <Files key={`${client.workspace}:${actor.id}:${bot.id}:${props.admin}`} {...props} />
}

function Files({ bot, actor, actors, admin, client, canManage, t, notify }: BotPanelProps) {
  const root = `/bots/${bot.id}/home`
  const scope = [client.workspace, actor.id, admin, root]
  const query = useQuery({ queryKey: scope, queryFn: () => client.v2<Home>('GET', root), staleTime: 0, retry: false })
  const action = useAction()
  const retry = useRef<{ payload: string; key: string } | null>(null)
  const [path, select] = useState('SOUL.md')
  const [tabs, setTabs] = useState([path])
  const [search, filter] = useState('')
  const [target, setTarget] = useState('')
  const [reason, setReason] = useState('')
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const history = useQuery({
    queryKey: [...scope, path],
    queryFn: () => client.v2<{ items: HomeFile[] }>('GET', root + '/history?path=' + encodeURIComponent(path)),
    enabled: query.isSuccess,
    staleTime: 0,
    retry: false,
  })
  if (query.isError) return <Notice error={query.error} retry={() => query.refetch()} />
  if (!query.data || !query.isFetchedAfterMount) return <p role="status">{t('正在拉取文件…', 'Pulling files…')}</p>
  const { items, proposals } = query.data
  const file = items.find((f) => f.path === path)
  const current = file?.content ?? ''
  const version = file?.version ?? 0
  const policy = homeAccess(path, admin)
  const write = bot.state !== 'archived' && actor.role !== 'viewer'
  const editable = write && (policy === 'approval' || policy === 'edit')
  const key = `home:${client.workspace}:${actor.id}:${bot.id}:${path}`
  const recoverable = editable && !!file && !path.startsWith('knowledge/private/')
  const draft = drafts[path]
  const content = draft?.content ?? current
  const stale = draft && draft.baseVersion !== version
  const pending = proposals.filter((p) => p.changes.some((f) => f.path === path))
  const proposed = new Set(proposals.flatMap((p) => p.changes.map((f) => f.path)))
  const newPaths = [...proposed]
    .filter((path) => !items.some((f) => f.path === path))
    .map((path) => ({ path, version: 0, content: '' }))
  const results = [...items, ...newPaths].filter(
    (f) => !search || `${f.path}\n${f.content ?? ''}`.toLowerCase().includes(search.toLowerCase()),
  )
  const folders = Object.groupBy(results, (f) => f.path.slice(0, f.path.lastIndexOf('/') + 1))
  const author = (id: string | null) => (id ? (actors.find((a) => a.id === id)?.name ?? id) : t('系统', 'System'))
  function open(next: string) {
    select(next)
    setTabs((prev) => (prev.includes(next) ? prev : [...prev, next]))
    setTarget('')
    action.reset()
  }
  function edit(value: string, baseVersion = draft?.baseVersion ?? version) {
    const next = { content: value, baseVersion }
    const discard = value === current && baseVersion === version
    setDrafts((prev) => {
      const copy = { ...prev }
      if (discard) delete copy[path]
      else copy[path] = next
      return copy
    })
    if (recoverable) {
      try {
        if (discard || unsafeHomeText(value)) sessionStorage.removeItem(key)
        else sessionStorage.setItem(key, JSON.stringify(next))
      } catch {
        notify(t('无法保存浏览器草稿', 'Browser draft unavailable'))
      }
    }
  }
  function save(operation: string, body: object, clear = false, next = path) {
    action.run(async () => {
      const payload = JSON.stringify([operation, body])
      if (retry.current?.payload !== payload) retry.current = { payload, key: idempotencyKey() }
      const result = await client.v2<HomeResult>('POST', root + '/' + operation, body, retry.current.key)
      retry.current = null
      if (clear) edit(current, version)
      setReason('')
      notify(
        result.status === 'pending'
          ? t('已提交审批，当前版本未变', 'Pending approval. Effective version unchanged.')
          : result.status === 'rejected'
            ? t('已拒绝', 'Rejected')
            : t('已生效', 'Applied'),
      )
      await Promise.all([query.refetch(), history.refetch()])
      if (next !== path) open(next)
    })
  }
  const note = reason.trim() || t('网页编辑', 'Web edit')
  const canCreate =
    write &&
    ['edit', 'approval'].includes(homeAccess(target, admin)) &&
    !items.some((f) => f.path === target) &&
    target.length <= 240 &&
    !unsafeHomeText(target)
  const language = path === 'SOUL.md' && content.match(/^Language: [^\r\n]*$/gm)
  return (
    <div className="w-stack" style={{ overflowWrap: 'anywhere' }}>
      <div className="w-row wrap">
        <input
          type="search"
          className="w-grow"
          aria-label={t('搜索文件', 'Search files')}
          placeholder={t('搜索路径和正文', 'Search paths and content')}
          value={search}
          onChange={(e) => filter(e.target.value)}
        />
        <button
          type="button"
          className="w-btn"
          onClick={() => {
            query.refetch()
            history.refetch()
          }}
        >
          {t('刷新', 'Refresh')}
        </button>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20 }}>
        <div className="w-stack" style={{ flex: '1 1 190px', minWidth: 0 }}>
          {Object.entries(folders).map(([folder, entries]) => (
            <details open key={folder}>
              <summary>{folder || 'Home'}</summary>
              {entries?.map((f) => (
                <button
                  type="button"
                  key={f.path}
                  className={'w-btn ' + (path === f.path ? 'tinted' : 'flat')}
                  style={{ width: '100%', justifyContent: 'start' }}
                  data-testid={'home-file-' + f.path}
                  onClick={() => open(f.path)}
                >
                  <span className="w-trunc">{f.path.slice(folder.length)}</span>
                  {f.content === null ? ' ×' : ''}
                  {drafts[f.path] ? ' •' : ''}
                  {proposed.has(f.path) && <small>{t('待审批', 'Pending')}</small>}
                  <span className="w-grow" />v{f.version}
                </button>
              ))}
            </details>
          ))}
          {!results.length && <p>{t('没有匹配文件', 'No matching files')}</p>}
          {write && (
            <>
              <label>
                {t('新建或移动到', 'Create or move to')}
                <input
                  data-testid="home-path"
                  value={target}
                  placeholder="knowledge/shared/Notes.md"
                  onChange={(e) => setTarget(e.target.value)}
                />
              </label>
              <div className="w-row wrap">
                <button
                  type="button"
                  className="w-btn"
                  disabled={!canCreate || action.busy}
                  onClick={() => open(target)}
                >
                  {t('新建', 'New file')}
                </button>
                {policy === 'edit' && file?.content != null && (
                  <button
                    type="button"
                    className="w-btn"
                    disabled={!canCreate || action.busy || !!draft || homeAccess(target, admin) !== 'edit'}
                    onClick={() =>
                      save(
                        'push',
                        {
                          changes: [
                            { path, baseVersion: version, content: null },
                            { path: target, baseVersion: 0, content: current },
                          ],
                          reason: note,
                        },
                        false,
                        target,
                      )
                    }
                  >
                    {t('移动', 'Move')}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
        <div className="w-stack" style={{ flex: '5 1 500px', minWidth: 0 }}>
          <div className="b-tabs">
            {tabs.map((tab) => (
              <button type="button" key={tab} aria-pressed={tab === path} onClick={() => open(tab)}>
                {tab}
                {drafts[tab] ? ' •' : ''}
              </button>
            ))}
          </div>
          <div className="w-row wrap">
            <strong data-testid="home-version">
              {file?.content === null
                ? t('已删除', 'Deleted')
                : version
                  ? t('生效版本', 'Effective')
                  : t('新文件', 'New file')}{' '}
              v{version}
            </strong>
            {draft && <span role="status">{t('未保存', 'Unsaved')}</span>}
            {recoverable && !draft && (
              <button
                type="button"
                className="w-btn flat"
                data-testid="home-draft"
                onClick={() =>
                  action.run(async () => {
                    const fresh = await query.refetch({ throwOnError: true })
                    if (!fresh.data?.items.some((f) => f.path === path)) return
                    const saved = sessionStorage.getItem(key)
                    if (!saved) return notify(t('本标签页没有草稿', 'No draft in this tab'))
                    const d = JSON.parse(saved)
                    if (typeof d.content === 'string' && Number.isInteger(d.baseVersion)) edit(d.content, d.baseVersion)
                  })
                }
              >
                {t('恢复草稿', 'Recover draft')}
              </button>
            )}
            <span className="w-grow" />
            <button type="button" className="w-btn flat" onClick={() => download(path, content)}>
              {t('下载', 'Download')}
            </button>
            {editable && (
              <label className="w-btn">
                {t('上传', 'Upload')}
                <input
                  disabled={action.busy}
                  hidden
                  type="file"
                  accept=".md,text/markdown"
                  onChange={(e) => {
                    const upload = e.target.files?.[0]
                    e.target.value = ''
                    if (upload)
                      action.run(async () => {
                        if (upload.size > 262144) throw Error(t('文件过大', 'File too large'))
                        const text = await upload.text()
                        if (unsafeHomeText(text) || text.length > 65536)
                          throw Error(t('请检查敏感内容和文件大小', 'Check file size and sensitive content'))
                        edit(text)
                      })
                  }}
                />
              </label>
            )}
          </div>
          {editable && language && language.length === 1 && (
            <label className="w-row">
              {t('人格 · 语言', 'Personality · Language')}
              <input
                disabled={action.busy}
                value={language[0]!.slice(10)}
                onChange={(e) => edit(content.replace(/^Language: [^\r\n]*$/m, () => `Language: ${e.target.value}`))}
              />
            </label>
          )}
          <div
            style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,260px),1fr))', gap: 16 }}
          >
            <textarea
              aria-label="Markdown"
              data-testid="home-editor"
              style={{ fontFamily: 'monospace' }}
              value={content}
              rows={10}
              maxLength={65536}
              readOnly={!editable || action.busy}
              onChange={(e) => edit(e.target.value)}
            />
            <div className="b-note" style={{ maxHeight: 340, overflow: 'auto' }}>
              <Description value={content} />
            </div>
          </div>
          {draft && difference(current, content)}
          {stale && (
            <div role="alert" className="b-note">
              {t(
                '已有更新。对比差异后确认新的基础版本。',
                'The file changed. Compare the diff before changing the base.',
              )}
              <button type="button" className="w-btn" onClick={() => edit(content, version)}>
                {t('采用新基础', 'Use new base')} v{version}
              </button>
            </div>
          )}
          {editable && (
            <div className="w-row wrap">
              <input
                className="w-grow"
                aria-label={t('原因', 'Reason')}
                maxLength={240}
                placeholder={t('修改原因', 'Reason for change')}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <button
                type="button"
                className="w-btn primary"
                data-testid="home-save"
                disabled={!draft || !!stale || action.busy}
                onClick={() => save('push', { changes: [{ path, baseVersion: version, content }], reason: note }, true)}
              >
                {policy === 'approval' ? t('提交审批', 'Request approval') : t('保存', 'Save')}
              </button>
              {draft ? (
                <button type="button" className="w-btn" onClick={() => edit(current, version)}>
                  {t('放弃草稿', 'Discard draft')}
                </button>
              ) : (
                file?.content != null &&
                !['SOUL.md', 'AGENTS.md'].includes(path) && (
                  <button
                    type="button"
                    className="w-btn danger"
                    disabled={action.busy}
                    onClick={() => {
                      if (confirm(t('删除文件？', 'Delete file?')))
                        save('push', { changes: [{ path, baseVersion: version, content: null }], reason: note })
                    }}
                  >
                    {t('删除', 'Delete')}
                  </button>
                )
              )}
            </div>
          )}
          <Notice error={action.error} retry={() => query.refetch()} />
          {pending.map((p) => (
            <div key={p.id} className="b-note">
              <strong>
                {t('待审批', 'Pending approval')} · {author(p.actorId)} · {p.reason}
              </strong>
              {p.changes.map((f) => (
                <div key={f.path}>
                  {f.path} · v{f.baseVersion}
                  {difference(items.find((x) => x.path === f.path)?.content ?? '', f.content ?? '')}
                </div>
              ))}
              {canManage && write && (
                <div className="w-row">
                  {(['approve', 'reject'] as const).map((decision) => (
                    <button
                      type="button"
                      className="w-btn"
                      key={decision}
                      disabled={action.busy}
                      data-testid={'home-' + decision}
                      onClick={() => save('review', { proposalId: p.id, decision })}
                    >
                      {decision === 'approve' ? t('批准', 'Approve') : t('拒绝', 'Reject')}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
          <h3>{t('版本历史', 'History')}</h3>
          <Notice error={history.error} />
          {!history.error &&
            history.data?.items.map((f) => (
              <div key={f.version} className="w-row wrap">
                <details className="w-grow" style={{ minWidth: 0, flexBasis: 260 }}>
                  <summary>
                    v{f.version} · {author(f.actorId)} · {new Date(f.createdAt).toLocaleString()} · {f.source}
                  </summary>
                  <p>
                    {f.reason} {f.reviewerId && ` · ${t('审批人', 'Reviewer')} ${author(f.reviewerId)}`}
                  </p>
                  {difference(current, f.content ?? '')}
                </details>
                {editable && f.content !== null && f.version < version && (
                  <button
                    type="button"
                    className="w-btn"
                    data-testid={'home-restore-' + f.version}
                    disabled={!!draft || action.busy}
                    onClick={() => save('restore', { path, version: f.version, baseVersion: version, reason: note })}
                  >
                    {t('恢复', 'Restore')} v{f.version}
                  </button>
                )}
              </div>
            ))}
        </div>
      </div>
    </div>
  )
}

export default { id: 'home', order: 2, label: ['文件', 'Files'], Component: Panel } satisfies BotPanel
