import { idempotencyKey } from './idempotency.ts'
import { useEffect, useState, type FormEvent } from 'react'
import { ArrowRight, FileUp, History, ShieldCheck } from 'lucide-react'
import type { Client, Project } from '../../../packages/sdk/index.ts'
import './import/import.css'

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
type Props = { client: Client; project: Project; lang: 'zh' | 'en'; refresh: () => void }
type Row = {
  ordinal: number
  key: string
  title: string
  status: string
  targetKey: string | null
  warnings: string[]
  error: string | null
  mappedStatus: string
  type: string
  assignee: { name: string; id: string; actorId: string | null } | null
  files: number
  records: number
  parent: string
}
type Job = {
  id: string
  mode: 'api' | 'csv'
  source: 'dc' | 'cloud'
  createdAt: string
  status: string
  total: number
  processed: number
  created: number
  updated: number
  skipped: number
  failed: number
  conflicts: number
  error: string | null
  enabledAt: string | null
  draftBots?: Record<string, { name: string; username: string }>
  identities?: Record<string, string>
  rows: Row[]
}
export default function Import(props: Props) {
  return <Migration key={`${props.client.workspace}:${props.project.id}`} {...props} />
}
function Migration({ client, project, lang, refresh }: Props) {
  const t = (zh: string, en: string) => (lang === 'zh' ? zh : en)
  const [mode, setMode] = useState('csv'),
    [source, setSource] = useState('cloud')
  const [history, setHistory] = useState<Job[]>([]),
    [job, setJob] = useState<Job | null>(null)
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [offset, setOffset] = useState(0)
  const [file, setFile] = useState<File | null>(null),
    [csv, setCsv] = useState('')
  const [url, setUrl] = useState(''),
    [key, setKey] = useState(project.key),
    [email, setEmail] = useState(''),
    [token, setToken] = useState('')
  const [mapping, setMapping] = useState('')
  const [approvedJob, setApprovedJob] = useState('')
  const drafts = Object.entries(job?.draftBots ?? {})
  const bindings = Object.entries(job?.identities ?? {})
  const needsDraftApproval = !!job && job.status === 'preview' && drafts.length > 0
  const names: Record<string, string> = {
    reading: '读取中',
    preview: '预览',
    running: '导入中',
    completed: '已完成',
    paused: '已暂停',
    failed: '失败',
    created: '已创建',
    updated: '已更新',
    skipped: '已跳过',
    conflict: '冲突',
    create: '待创建',
    update: '待更新',
    skip: '将跳过',
  }
  const label = (s: string) => t(names[s] ?? s, s)
  const active = job?.status === 'running' || job?.status === 'reading'
  const list = `/imports?projectId=${project.id}&refresh=${job?.id ?? ''}-${job?.status ?? ''}`
  useEffect(() => {
    let live = true
    client
      .get<{ items: Job[] }>(list)
      .then((r) => {
        if (live) setHistory(r.items)
      })
      .catch((e) => {
        if (live) setError(message(e))
      })
    return () => {
      live = false
    }
  }, [client, list])
  useEffect(() => {
    if (!job || !active || busy) return
    let live = true
    const timer = setTimeout(
      () =>
        client
          .get<Job>(`/imports/${job.id}?offset=${offset}`)
          .then((r) => {
            if (!live) return
            setJob(r)
            setError('')
            if (r.status === 'completed') refresh()
          })
          .catch((e) => {
            if (live) setError(message(e))
          }),
      1500,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [job, active, busy, client, offset, refresh])
  async function run(load: () => Promise<Job>, start = 0) {
    setError('')
    setBusy(true)
    try {
      const result = await load()
      setApprovedJob('')
      setJob(result)
      setOffset(start)
      setToken('')
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  function preview(e: FormEvent) {
    e.preventDefault()
    void run(async () => {
      let config: unknown
      try {
        config = JSON.parse(mapping.trim() || '{}')
      } catch {
        throw new Error(t('映射必须是有效的 JSON', 'Enter valid JSON for the mappings'))
      }
      const details =
        mode === 'csv' ? { csv: file ? await file.text() : csv } : { projectKey: key, email: email || undefined, token }
      return client.post<Job>(
        '/imports',
        { source, mode, url, projectId: project.id, mapping: config, ...details },
        idempotencyKey(),
      )
    })
  }
  const open = (id: string, start = 0) => run(() => client.get<Job>(`/imports/${id}?offset=${start}`), start)
  const action = (path: string, title: string, primary = false) => (
    <button
      type="button"
      className={primary ? 'ji-primary' : ''}
      disabled={busy || (path === 'confirm' && needsDraftApproval && approvedJob !== job?.id)}
      data-testid={`import-${path}`}
      onClick={() =>
        run(() =>
          client.post<Job>(
            `/imports/${job?.id}/${path}`,
            path === 'confirm' && needsDraftApproval && approvedJob === job?.id
              ? { createDraftBots: true }
              : path === 'retry' && token
                ? { token, email: email || undefined }
                : {},
            idempotencyKey(),
          ),
        )
      }
    >
      {title}
    </button>
  )
  const auth = (
    <div className="ji-pair">
      <label>
        {t('Jira 邮箱', 'Jira email')}
        <input
          type="email"
          autoComplete="off"
          required={(job?.source ?? source) === 'cloud'}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </label>
      <label>
        {t('API 令牌', 'API token')}
        <input
          type="password"
          autoComplete="new-password"
          required
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
      </label>
    </div>
  )
  return (
    <section className="ji" aria-busy={busy}>
      <div className="ji-page">
        <header>
          <div>
            <h2>{t('从 Jira 导入', 'Import from Jira')}</h2>
            <p>
              {t('目标项目', 'Destination')} · {project.name} ({project.key})
            </p>
          </div>
          {job && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setJob(null)
                setError('')
                setToken('')
              }}
            >
              {t('新建导入', 'New import')}
            </button>
          )}
        </header>
        {error && <p role="alert">{error}</p>}
        <div className="ji-layout">
          <main>
            {!job ? (
              <form onSubmit={preview}>
                <div className="ji-pair">
                  <label>
                    {t('来源', 'Source')}
                    <select value={source} onChange={(e) => setSource(e.target.value)}>
                      <option value="cloud">Jira Cloud</option>
                      <option value="dc">Jira Data Center</option>
                    </select>
                  </label>
                  <label>
                    {t('导入方式', 'Method')}
                    <select value={mode} onChange={(e) => setMode(e.target.value)}>
                      <option value="csv">CSV</option>
                      <option value="api">REST API</option>
                    </select>
                  </label>
                </div>
                {mode === 'csv' && (
                  <>
                    <label className="ji-file">
                      <FileUp size={18} />
                      {t('选择 UTF-8 CSV 文件', 'Choose a UTF-8 CSV file')}
                      <input
                        type="file"
                        accept=".csv,text/csv"
                        data-testid="import-file"
                        onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                      />
                    </label>
                    {file ? (
                      <button type="button" onClick={() => setFile(null)}>
                        {t('移除', 'Remove')} {file.name}
                      </button>
                    ) : (
                      <label>
                        {t('或粘贴 CSV 内容', 'Or paste CSV')}
                        <textarea
                          required
                          rows={5}
                          data-testid="import-csv"
                          value={csv}
                          placeholder={'Issue key,Summary,Status\nABC-1,Example,To Do'}
                          onChange={(e) => setCsv(e.target.value)}
                        />
                      </label>
                    )}
                  </>
                )}
                <label>
                  {t('Jira 地址', 'Jira base URL')}{' '}
                  {mode === 'csv' && t('（可选，用于来源链接）', '(optional for source links)')}
                  <input
                    type="url"
                    placeholder="https://example.atlassian.net"
                    required={mode === 'api'}
                    value={url}
                    onChange={(e) => setUrl(e.target.value.trim())}
                  />
                </label>
                {mode === 'api' && (
                  <>
                    <label>
                      {t('来源项目 Key', 'Source project key')}
                      <input required value={key} onChange={(e) => setKey(e.target.value)} />
                    </label>
                    {auth}
                    <p>
                      {t(
                        '仅支持公开 HTTPS 地址。凭据加密暂存至作业完成。',
                        'Public HTTPS only. Credentials are encrypted until the job finishes.',
                      )}
                    </p>
                  </>
                )}
                <details>
                  <summary>{t('字段、状态、类型和身份映射', 'Field, status, type and identity mappings')}</summary>
                  <p>
                    {t(
                      '仅填写已确认的身份 ID 对照。未匹配的用户仅保留历史归属。',
                      'Map only confirmed identity IDs. Unmatched users retain historical attribution only.',
                    )}
                  </p>
                  {client.version === 'v2' && (
                    <p>
                      {t(
                        '如需保留旧机器人署名，可另填草稿映射。确认前不会创建 Bot。',
                        'Use a separate draft map for retired identities. No Bot is created during preview.',
                      )}{' '}
                      <code>{'{"draftBots":{"old-id":{"name":"Legacy","username":"legacy"}}}'}</code>
                    </p>
                  )}
                  <textarea
                    data-testid="import-mapping"
                    aria-label={t('映射', 'Mappings')}
                    rows={6}
                    value={mapping}
                    onChange={(e) => setMapping(e.target.value)}
                    placeholder={
                      '{\n  "fields": {"Subject": "title"},\n  "statuses": {"Open": "To Do"},\n  "types": {"Defect": "Bug"},\n  "identities": {}\n}'
                    }
                  />
                </details>
                <p>
                  <ShieldCheck size={15} />{' '}
                  {t(
                    '预览不会写入工作项，也不会触发通知或自动化。',
                    'Preview creates no issues and triggers no notifications or rules.',
                  )}
                </p>
                <button type="submit" className="ji-primary" disabled={busy} data-testid="import-preview">
                  {t('预览导入', 'Preview import')} <ArrowRight size={15} />
                </button>
              </form>
            ) : (
              <div className="ji-result">
                <header>
                  <strong>
                    Jira {job.source === 'dc' ? 'Data Center' : 'Cloud'} · {job.mode.toUpperCase()}
                  </strong>
                  <strong role="status">{label(job.status)}</strong>
                </header>
                <p>
                  {job.processed} / {job.total} {t('条', 'issues')} · {t('已创建', 'Created')} {job.created} ·{' '}
                  {t('已更新', 'Updated')} {job.updated} · {t('跳过', 'Skipped')} {job.skipped} · {t('失败', 'Failed')}{' '}
                  {job.failed} · {t('冲突', 'Conflicts')} {job.conflicts}
                </p>
                {active && <progress value={job.processed} max={job.total || 1} />}
                {job.error && <p role="alert">{job.error}</p>}
                {job.status === 'preview' && (
                  <p>
                    {t(
                      '确认后将在后台写入数据，不覆盖本地编辑。',
                      'Confirmation starts a background import. Local edits will not be overwritten.',
                    )}
                  </p>
                )}
                {job.mode === 'api' &&
                  (job.status === 'failed' || (job.status === 'completed' && job.failed > 0)) &&
                  auth}
                {(bindings.length > 0 || drafts.length > 0) && (
                  <section className="ji-attribution" data-testid="import-attribution">
                    <strong>{t('身份映射', 'Identity mapping')}</strong>
                    {bindings.map(([source, id]) => (
                      <p key={source}>
                        {source} → {id}
                      </p>
                    ))}
                    {drafts.map(([source, draft]) => (
                      <p key={source}>
                        {source} → {draft.name} · @{draft.username} · {t('草稿 Bot', 'Draft Bot')}
                      </p>
                    ))}
                    {needsDraftApproval && (
                      <label>
                        <input
                          type="checkbox"
                          data-testid="import-drafts"
                          checked={approvedJob === job.id}
                          disabled={busy}
                          onChange={(e) => setApprovedJob(e.target.checked ? job.id : '')}
                        />
                        {t(
                          '为导入记录中实际引用的账号创建无权限的草稿 Bot',
                          'Create unprivileged draft Bots for referenced accounts',
                        )}
                      </label>
                    )}
                  </section>
                )}
                <div className="ji-actions">
                  {job.status === 'preview' && action('confirm', t('确认导入', 'Confirm import'), true)}
                  {active && action('pause', t('暂停', 'Pause'))}
                  {job.status === 'paused' && action('resume', t('继续', 'Resume'), true)}
                  {(job.status === 'failed' || (job.status === 'completed' && job.failed > 0)) &&
                    action('retry', t('重试失败记录', 'Retry failed rows'), true)}
                  {job.status === 'completed' &&
                    !job.enabledAt &&
                    action('enable', t('启用后续自动化', 'Enable future automation'))}
                  {job.enabledAt && t('已启用后续自动化', 'Future automation enabled')}
                  <button type="button" disabled={busy} onClick={() => open(job.id, offset)}>
                    {t('刷新', 'Refresh')}
                  </button>
                </div>
                <div className="ji-table">
                  <table>
                    <thead>
                      <tr>
                        <th>{t('来源 / 目标', 'Source / target')}</th>
                        <th>{t('工作项', 'Issue')}</th>
                        <th>{t('结果及提示', 'Result and notes')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {job.rows.map((row) => (
                        <tr key={row.ordinal}>
                          <td>
                            {row.key || `#${row.ordinal}`}
                            {row.targetKey && <p>→ {row.targetKey}</p>}
                          </td>
                          <td>
                            {row.title}
                            <p>
                              {row.type} · {row.mappedStatus}
                              {row.parent && ` · ↑${row.parent}`}
                            </p>
                            {row.assignee && (
                              <p>
                                {row.assignee.name} · {row.assignee.actorId ?? t('历史身份', 'Historical identity')}
                              </p>
                            )}
                            <p>
                              {row.records} {t('记录', 'records')} · {row.files} {t('附件', 'files')}
                            </p>
                          </td>
                          <td>
                            {label(row.status)}
                            {row.error && <p className="ji-error">{row.error}</p>}
                            {row.warnings.length > 0 && (
                              <details>
                                <summary>
                                  {row.warnings.length} {t('条提示', 'notes')}
                                </summary>
                                {[...new Set(row.warnings)].map((w) => (
                                  <p key={w}>{w}</p>
                                ))}
                              </details>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="ji-actions">
                  {offset > 0 && (
                    <button type="button" onClick={() => open(job.id, offset - 100)}>
                      {t('上一页', 'Previous')}
                    </button>
                  )}
                  {offset + 100 < job.total && (
                    <button type="button" onClick={() => open(job.id, offset + 100)}>
                      {t('下一页', 'Next')}
                    </button>
                  )}
                </div>
              </div>
            )}
          </main>
          <aside>
            <strong>
              <History size={15} /> {t('导入记录', 'Import history')}
            </strong>
            {!history.length && <p>{t('暂无记录', 'No imports yet')}</p>}
            {history.map((h) => (
              <button
                type="button"
                key={h.id}
                disabled={busy}
                aria-current={job?.id === h.id}
                onClick={() => open(h.id)}
              >
                <b>
                  {h.source === 'dc' ? 'Data Center' : 'Cloud'} · {h.mode.toUpperCase()} · {h.total}
                </b>
                <span>
                  {label(job?.id === h.id ? job.status : h.status)} · {new Date(h.createdAt).toLocaleString(lang)}
                </span>
              </button>
            ))}
          </aside>
        </div>
      </div>
    </section>
  )
}
