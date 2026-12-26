import { useCallback, useEffect, useRef, useState } from 'react'
import type { Repositories, shareCommand } from '../../runner/desktop-repositories.ts'
import type { WorkspaceCommand as LocalCommand, WorkspaceView as LocalView } from '../../runner/desktop-workspaces.ts'

type WorkspaceCommand = LocalCommand | ReturnType<typeof shareCommand.parse>
type WorkspaceView = LocalView & Partial<Awaited<ReturnType<Repositories['handle']>>>
type Props = { page: 'workspace' | 'storage'; zh: boolean; call: (input: unknown) => Promise<unknown> }
const size = (n: number) =>
  n < 1024
    ? `${n} B`
    : n < 1048576
      ? `${(n / 1024).toFixed(1)} KB`
      : n < 1e9
        ? `${(n / 1048576).toFixed(1)} MB`
        : `${(n / 1e9).toFixed(1)} GB`
export function Workspaces({ page, zh, call }: Props) {
  const t = (cn: string, en: string) => (zh ? cn : en)
  const [data, setData] = useState<WorkspaceView>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(false),
    [last, setLast] = useState<WorkspaceCommand>(),
    [path, setPath] = useState(''),
    [name, setName] = useState(''),
    [project, setProject] = useState(''),
    [depth, setDepth] = useState(2),
    [repo, setRepo] = useState(''),
    [ref, setRef] = useState('HEAD'),
    [picked, setPicked] = useState<NonNullable<WorkspaceView['choices']>>([]),
    [query, setQuery] = useState(''),
    [filter, setFilter] = useState(''),
    [file, setFile] = useState<{ id: string; file: File }>(),
    [note, setNote] = useState(''),
    [until, setUntil] = useState(''),
    [confirm, setConfirm] = useState('')
  const pending = useRef(false)
  const run = useCallback(
    async (c: WorkspaceCommand) => {
      if (pending.current) return
      pending.current = true
      setBusy(true)
      setError(false)
      setConfirm('')
      setLast(undefined)
      try {
        const response = (await call(c)) as WorkspaceView
        setData(response)
        setLast(c.action === 'input' ? undefined : c)
        if (c.action === 'changes') setPicked([])
        if (c.action === 'input') setFile(undefined)
      } catch {
        setError(true)
      } finally {
        pending.current = false
        setBusy(false)
      }
    },
    [call],
  )
  useEffect(() => {
    void run({ action: 'list' })
  }, [run])
  useEffect(() => {
    if (!data?.homes.length) return
    const timer = setTimeout(
      () => {
        setData(undefined)
        void run({ action: 'list' })
      },
      Math.max(0, Math.min(...data.homes.map((h) => h.expires)) - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [data, run])
  const reasons: Record<string, string> = {
    pinned: t('已固定', 'Pinned'),
    pending: t('待交接', 'Pending handoff'),
    open: t('使用中', 'Open'),
    retained: t('保留期内', 'Retained'),
    changed: t('有修改或引用', 'Changes or references'),
    unknown: t('需核实，已保护', 'Verify before use'),
    safe: t('可安全清理', 'Eligible'),
  }
  const review = data?.review
  const preview = review && (
    <div>
      <p>
        {t('基线', 'Baseline')} <code>{review.base}</code> · {size(review.bytes)}
      </p>
      {review.files.map((f) => (
        <div key={f.path}>
          {f.change === 'added' ? '+' : f.change === 'deleted' ? '−' : '~'} {f.path} ·{' '}
          {f.binary ? t('二进制', 'Binary') : `+${f.added} −${f.removed}`}
        </div>
      ))}
      {review.through !== undefined && (
        <p>
          {size(review.through)} / {size(review.bytes)}
        </p>
      )}
      <pre style={{ maxHeight: 280, overflow: 'auto', fontSize: 12 }}>{review.patch}</pre>
      {review.cursor && (last?.action === 'preview' || last?.action === 'diff') && (
        <button type="button" disabled={busy} onClick={() => run({ ...last, cursor: review.cursor })}>
          {t('继续检查下一段', 'Review next section')}
        </button>
      )}
    </div>
  )
  const storage = page === 'storage'
  return (
    <div aria-busy={busy}>
      <div className="rd-actions">
        <button type="button" disabled={busy} onClick={() => run({ action: 'list' })}>
          {busy ? t('检查中…', 'Checking…') : t('重新检查', 'Refresh')}
        </button>
        {error && (
          <span role="alert">
            {t(
              '操作被拒绝。请检查权限、空间、文件和版本后重试。',
              'Refused. Check access, space, files and versions before retrying.',
            )}
          </span>
        )}
      </div>
      {data && (
        <fieldset disabled={busy} style={{ padding: 0, border: 0, minWidth: 0, margin: 0 }}>
          {last && data.result && (
            <section role="status">
              {last.action === 'cleanup'
                ? `${t('磁盘可用空间增加', 'Free space increase')} ${size(Number(data.result))}`
                : data.result}
            </section>
          )}
          {data.free < 20e9 && (
            <p role="alert">
              {data.free <= 5e9
                ? t('可用空间不足，停止新增', 'Low space. New writes blocked.')
                : data.free <= 10e9
                  ? t('不足 10 GB，暂停克隆和新工作树。', 'Under 10 GB. Clones and new worktrees blocked.')
                  : t('剩余空间不足 20 GB，请检查存储', 'Under 20 GB free. Review storage.')}
            </p>
          )}
          {storage ? (
            <section>
              <h2>{t('本机存储', 'Local storage')}</h2>
              {data.incomplete && (
                <p role="alert">
                  {t(
                    '部分目录无法核实，占用统计可能不完整。',
                    'Some directories could not be verified. Totals may be incomplete.',
                  )}
                </p>
              )}
              <meter style={{ width: '100%' }} value={data.total - data.free} max={data.total} />
              <p>
                {size(data.free)} / {size(data.total)} {t('可用', 'available')}
              </p>
              {[
                [t('工作区', 'Workspaces'), data.items],
                [t('可清理', 'Eligible'), data.items.filter((w) => w.cleanup)],
                [t('已固定', 'Pinned'), data.items.filter((w) => w.reason === 'pinned')],
                [t('待交接', 'Pending'), data.items.filter((w) => w.changes && w.delivery?.state !== 'received')],
              ].map(([title, items]) => (
                <div className="rd-line" key={String(title)}>
                  <span>{String(title)}</span>
                  <strong>{size((items as WorkspaceView['items']).reduce((sum, w) => sum + w.bytes, 0))}</strong>
                </div>
              ))}
              <div className="rd-line">
                {t('托管仓库', 'Managed repositories')}
                <strong>{size(data.managed)}</strong>
              </div>
              <div className="rd-line">
                Bot Home<strong>{size(data.homeBytes)}</strong>
              </div>
              <div className="rd-line">
                {t('补丁存档', 'Patch archives')}
                <strong>{size(data.archives)}</strong>
              </div>
              <p>
                {t(
                  '估算文件大小。成功保留 24 小时，其他结果保留 7 天。只清理未变动且无保护的托管副本。',
                  'Estimated file sizes. Success retained 24 hours, other outcomes 7 days. Only unchanged, unprotected managed copies qualify.',
                )}
              </p>
            </section>
          ) : (
            <>
              <section>
                <h2>{t('仓库与本机目录', 'Repositories and folders')}</h2>
                <p>
                  {t(
                    '仅在本机登记，不授予写权限。工作树不是沙箱。',
                    'Local registration grants no write access. A worktree is not a sandbox.',
                  )}
                </p>
                <div className="rd-actions">
                  <label>
                    {t('别名', 'Alias')} <input maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
                  </label>
                  <label>
                    {t('项目（可选）', 'Project (optional)')}{' '}
                    <input value={project} onChange={(e) => setProject(e.target.value)} />
                  </label>
                </div>
                <label>
                  {t('本机绝对路径', 'Absolute local path')}{' '}
                  <input style={{ width: '95%' }} value={path} onChange={(e) => setPath(e.target.value)} />
                </label>
                <div className="rd-actions">
                  <label>
                    {t('深度', 'Depth')}{' '}
                    <input
                      type="number"
                      min={0}
                      max={5}
                      value={depth}
                      onChange={(e) => setDepth(Number(e.target.value))}
                    />
                  </label>
                  <button type="button" disabled={!path} onClick={() => run({ action: 'scan', path, depth })}>
                    {t('发现仓库', 'Scan')}
                  </button>
                  <button
                    type="button"
                    disabled={!path || !name}
                    onClick={() => run({ action: 'register', path, name, ...(project ? { project } : {}) })}
                  >
                    {t('登记此路径', 'Register path')}
                  </button>
                </div>
                {last?.action === 'scan' && (
                  <div>
                    {data.candidates?.length
                      ? data.candidates.map((p) => (
                          <button
                            type="button"
                            key={p}
                            onClick={() => {
                              setPath(p)
                              setName(p.split('/').pop() ?? '')
                            }}
                          >
                            {p}
                          </button>
                        ))
                      : t('未发现仓库', 'No repositories found')}
                  </div>
                )}
                <details>
                  <summary>{t('私有 GitHub 仓库', 'Private GitHub repository')}</summary>
                  <p>
                    {t(
                      '使用本机 SSH Agent 和已验证主机，只授权此次克隆。无推送。',
                      'Use the local SSH agent and a known host for one clone only. No push.',
                    )}
                  </p>
                  <label>
                    GitHub{' '}
                    <input placeholder="owner/repository" value={repo} onChange={(e) => setRepo(e.target.value)} />
                  </label>
                  <button
                    type="button"
                    disabled={!repo || !name}
                    onClick={() => run({ action: 'clone', repo, name, approveRead: true })}
                  >
                    {t('批准只读克隆', 'Approve read-only clone')}
                  </button>
                </details>
                {data.sources.map((s) => (
                  <details key={s.id}>
                    <summary>
                      {s.name} · {s.kind} {s.project}
                    </summary>
                    <p>{s.path}</p>
                    {data.shares
                      ?.filter((v) => v.id === s.id)
                      .map((v) => (
                        <p key={v.generation}>
                          {data.links?.find((l) => l.id === v.connection)?.name ?? t('已断开', 'Disconnected')} ·{' '}
                          {v.base}{' '}
                          <button type="button" onClick={() => run({ action: 'unshare', generation: v.generation })}>
                            {t('撤销共享', 'Revoke sharing')}
                          </button>
                        </p>
                      ))}
                    {s.kind === 'folder' ? (
                      <p>{t('可拖入文件至独立工作区。', 'Drop selected files into an isolated workspace.')}</p>
                    ) : (
                      <>
                        <button type="button" onClick={() => run({ action: 'changes', id: s.id })}>
                          {t('选择基线与文件', 'Choose baseline and files')}
                        </button>
                        {last?.action === 'changes' && last.id === s.id && (
                          <>
                            <p>
                              {t(
                                '默认仅已提交版本。文件快照基于 HEAD。',
                                'Committed files only by default. File selection requires the HEAD commit.',
                              )}
                            </p>
                            <label>
                              {t('提交、分支或标签', 'Commit, branch or tag')}{' '}
                              <input value={ref} onChange={(e) => setRef(e.target.value)} />
                            </label>
                            {data.choices?.map((f) => (
                              <div key={f.path + f.version}>
                                <label>
                                  <input
                                    type="checkbox"
                                    checked={picked.some((x) => x.version === f.version && x.path === f.path)}
                                    onChange={(e) =>
                                      setPicked([
                                        ...picked.filter((x) => x.path !== f.path),
                                        ...(e.target.checked ? [f] : []),
                                      ])
                                    }
                                  />
                                  {f.path} · {f.version === 'index' ? t('暂存', 'Staged') : t('工作目录', 'Working')}
                                </label>
                              </div>
                            ))}
                            <button
                              type="button"
                              onClick={() => run({ action: 'preview', id: s.id, ref, selection: picked })}
                            >
                              {t('预览快照', 'Preview snapshot')}
                            </button>
                          </>
                        )}
                        {last?.action === 'preview' && last.id === s.id && review && (
                          <>
                            {preview}
                            {!last.selection.length &&
                              data.links?.map((l) => (
                                <button
                                  type="button"
                                  key={l.id}
                                  onClick={() =>
                                    run({
                                      action: 'share',
                                      id: s.id,
                                      base: review.base,
                                      digest: review.digest,
                                      connection: l.id,
                                    })
                                  }
                                >
                                  {t(
                                    '仅公开别名并固定基线，执行需另批',
                                    'Share alias and pin baseline; execution requires separate approval',
                                  )}{' '}
                                  · {l.name}
                                </button>
                              ))}
                            <button
                              type="button"
                              className="rd-primary"
                              disabled={!!review.cursor}
                              onClick={() =>
                                run({
                                  id: last.id,
                                  ref: last.ref,
                                  selection: last.selection,
                                  action: 'create',
                                  digest: review.digest,
                                  reviewed: review.reviewed,
                                  name: s.name,
                                })
                              }
                            >
                              {t('确认并创建隔离树', 'Confirm and create isolated tree')}
                            </button>
                          </>
                        )}
                      </>
                    )}
                  </details>
                ))}
              </section>
              <section>
                <h2>{t('独立工作区', 'Standalone workspace')}</h2>
                <button
                  type="button"
                  onClick={() => run({ action: 'empty', name: name || t('临时工作区', 'Temporary') })}
                >
                  {t('新建空目录', 'Create empty workspace')}
                </button>
              </section>
              <section>
                <h2>Bot Home</h2>
                {!data.homes.length && (
                  <p>
                    {t(
                      '没有可核验的已发布版本。未授权读取或同步。',
                      'No verified publication. Reading and sync are disabled.',
                    )}
                  </p>
                )}
                {data.homes.map((h) => (
                  <details key={h.key}>
                    <summary>
                      {h.name} ·{' '}
                      {h.conflict
                        ? t('冲突', 'Conflict')
                        : h.localVersion === h.version
                          ? t('已同步', 'Synced')
                          : t('待同步', 'Pending sync')}
                    </summary>
                    <p>
                      Bot {h.bot} · Agent {h.agent}
                    </p>
                    <p>
                      {t('平台', 'Published')} v{h.version} · {t('本机', 'Local')} {h.localVersion ?? '—'} ·{' '}
                      {size(h.bytes)} {h.synced && new Date(h.synced).toLocaleString()}
                    </p>
                    <p>
                      {t(
                        '本机只读，同步保留旧副本，不修改正在执行的版本。',
                        'Read only. Sync keeps the prior copy and does not change current runs.',
                      )}
                    </p>
                    <div className="rd-actions">
                      {(['compare', 'sync', 'export'] as const).map((operation) => (
                        <button
                          type="button"
                          key={operation}
                          disabled={operation === 'export' && (!h.allowExport || !h.localVersion)}
                          onClick={() => run({ action: 'home', key: h.key, operation, digest: h.digest })}
                        >
                          {operation === 'compare'
                            ? t('比较', 'Compare')
                            : operation === 'sync'
                              ? t('保留并同步', 'Keep and sync')
                              : t('导出本机版本', 'Export local')}
                        </button>
                      ))}
                    </div>
                    {last?.action === 'home' && last.key === h.key && data.comparison && (
                      <div style={{ whiteSpace: 'pre-wrap' }}>
                        <strong>{t('平台', 'Published')}</strong>
                        <p>{data.comparison.published}</p>
                        <strong>{t('本机', 'Local')}</strong>
                        <p>{data.comparison.local}</p>
                      </div>
                    )}
                  </details>
                ))}
              </section>
            </>
          )}
          <div className="rd-actions">
            <input
              aria-label={t('筛选工作区', 'Filter workspaces')}
              placeholder={t('名称、路径或项目', 'Name, path or project')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <select aria-label={t('保留原因', 'Retention')} value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="">{t('全部状态', 'All states')}</option>
              {Object.entries(reasons).map(([v, title]) => (
                <option key={v} value={v}>
                  {title}
                </option>
              ))}
            </select>
          </div>
          {!data.items.length && <p>{t('没有工作区', 'No workspaces')}</p>}
          {data.items
            .filter(
              (w) =>
                (!filter || w.reason === filter) &&
                [w.name, w.cwd, data.sources.find((s) => s.id === w.source)?.project]
                  .join(' ')
                  .toLowerCase()
                  .includes(query.toLowerCase()),
            )
            .map((w) => {
              const id = w.id
              return (
                <section key={id}>
                  <div className="rd-line">
                    <strong>
                      {w.name} · {size(w.bytes)}
                    </strong>
                    <span>{reasons[w.reason]}</span>
                  </div>
                  <p>
                    {new Date(w.created).toLocaleString()} · {w.base.slice(0, 12)} · {w.changes ?? '?'}{' '}
                    {t('项更改', 'changes')}
                  </p>
                  <code>{w.cwd}</code>
                  {w.snapshot.length > 0 && (
                    <details>
                      <summary>
                        {t('基线与快照', 'Baseline and snapshot')} · {w.snapshot.length}
                      </summary>
                      <code>{w.base}</code>
                      {w.snapshot.map((f) => (
                        <p key={f.path}>
                          {f.path} · {f.version === 'index' ? t('暂存', 'Staged') : t('工作目录', 'Working')}
                        </p>
                      ))}
                    </details>
                  )}
                  {w.expires && (
                    <p>
                      {w.finish?.outcome} · {t('最早清理', 'Eligible after')} {new Date(w.expires).toLocaleString()}
                    </p>
                  )}
                  {w.delivery && (
                    <p>
                      {w.reason === 'unknown'
                        ? t('无法核实交接，请复查', 'Delivery unverified. Review again.')
                        : w.delivery.state === 'received'
                          ? `${t('本机接收凭据', 'Local receipt')} ${w.delivery.receipt}`
                          : t('交接失败，请重试', 'Delivery failed. Retry.')}
                    </p>
                  )}
                  {!storage && !w.finish && (
                    <details
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault()
                        const f = e.dataTransfer.files[0]
                        if (f) setFile({ id, file: f })
                      }}
                    >
                      <summary>{t('拖入或选择输入文件', 'Drop or select input')}</summary>
                      <input
                        type="file"
                        onChange={(e) => {
                          const f = e.target.files?.[0]
                          if (f) setFile({ id, file: f })
                        }}
                      />
                      {file?.id === id && (
                        <div>
                          <p>
                            {file.file.name} · {size(file.file.size)} → {w.name}/inputs
                          </p>
                          <button
                            type="button"
                            disabled={file.file.size > 81920}
                            onClick={async () => {
                              try {
                                const bytes = new Uint8Array(await file.file.arrayBuffer())
                                let text = ''
                                for (const b of bytes) text += String.fromCharCode(b)
                                await run({ action: 'input', id, name: file.file.name, data: btoa(text) })
                              } catch {
                                setError(true)
                              }
                            }}
                          >
                            {t('确认本机复制（最多 80 KB）', 'Confirm local copy (80 KB max)')}
                          </button>
                        </div>
                      )}
                    </details>
                  )}
                  <div className="rd-actions">
                    <button type="button" onClick={() => run({ action: 'diff', id })}>
                      {t('查看差异与导出', 'Diff and export')}
                    </button>
                    {w.pin && (
                      <button type="button" onClick={() => run({ action: 'pin', id, pin: null })}>
                        {t('取消固定', 'Unpin')} · {w.pin.note} {w.pin.until && new Date(w.pin.until).toLocaleString()}
                      </button>
                    )}
                  </div>
                  {last?.action === 'diff' && last.id === id && review && (
                    <>
                      {preview}
                      {review.files.length > 0 && (
                        <>
                          <p>
                            SHA-256 · <code style={{ overflowWrap: 'anywhere' }}>{review.patchSha256}</code>
                            <br />
                            {t('本机补丁目标', 'Local patch destination')} · {data.target}/exports · {data.target}/inbox
                          </p>
                          <p>
                            {t(
                              '请一并保留 .patch 和 .patch.json 校验清单。导出不算交接，不会上传至平台。',
                              'Keep the .patch and .patch.json manifest together. Export is not handoff. Neither action uploads to the platform.',
                            )}
                          </p>
                          <div className="rd-actions">
                            {(['export', 'handoff'] as const).map((action) => (
                              <button
                                type="button"
                                key={action}
                                disabled={!!review.cursor}
                                onClick={() => run({ action, id, digest: review.digest, reviewed: review.reviewed })}
                              >
                                {action === 'export'
                                  ? t('导出补丁', 'Export patch')
                                  : t('交接至本机收件箱', 'Deliver to local inbox')}
                              </button>
                            ))}
                          </div>
                        </>
                      )}
                    </>
                  )}
                  {!w.pin && (
                    <details>
                      <summary>{t('固定工作区', 'Pin workspace')}</summary>
                      <label>
                        {t('备注', 'Note')} <input value={note} onChange={(e) => setNote(e.target.value)} />
                      </label>
                      <label>
                        {t('到期（可选）', 'Until (optional)')}{' '}
                        <input type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} />
                      </label>
                      <button
                        type="button"
                        disabled={!note}
                        onClick={() =>
                          run({ action: 'pin', id, pin: { note, until: until ? Date.parse(until) : null } })
                        }
                      >
                        {t('固定', 'Pin')}
                      </button>
                    </details>
                  )}
                  {!w.finish && (
                    <details>
                      <summary>{t('结束本机使用', 'Finish local use')}</summary>
                      <p>{t('确认不再使用后开始计算保留期。', 'Confirm no longer in use to start retention.')}</p>
                      {(['success', 'failed', 'cancelled', 'interrupted'] as const).map((outcome, i) => (
                        <button type="button" key={outcome} onClick={() => run({ action: 'finish', id, outcome })}>
                          {zh ? ['成功', '失败', '取消', '中断'][i] : outcome}
                        </button>
                      ))}
                    </details>
                  )}
                  {storage &&
                    w.cleanup &&
                    (confirm === id ? (
                      <button type="button" onClick={() => run({ action: 'cleanup', id, digest: w.cleanup! })}>
                        {t('确认永久删除托管副本', 'Confirm permanent removal of managed copy')} · {size(w.bytes)}
                      </button>
                    ) : (
                      <button type="button" onClick={() => setConfirm(id)}>
                        {t('预览清理', 'Preview cleanup')}
                      </button>
                    ))}
                </section>
              )
            })}
        </fieldset>
      )}
    </div>
  )
}
