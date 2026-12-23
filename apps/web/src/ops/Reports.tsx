import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import type { Issue, Page, RecordItem } from '../../../../packages/contracts/index.ts'
import { fields, IssueLink, IssueSelect, Results, str, text, useOps, useRows } from './shared.tsx'
import { collect, summarize } from './metrics.ts'

export function Reports() {
  const { client, project, t, date, who, writable, save } = useOps()
  const [sprint, setSprint] = useState('')
  const sprints = useRows<RecordItem>(`/records?kind=sprint&projectId=${project.id}`)
  const report = useQuery({
    queryKey: ['report', project.id],
    queryFn: async () => {
      const getAll = <T extends { id: string }>(path: string) =>
        collect((offset) => client.get<Page<T>>(`${path}&projectId=${project.id}&limit=1000&offset=${offset}`))
      const [issues, logs] = await Promise.all([
        getAll<Issue>('/issues?sort=rank'),
        getAll<RecordItem>('/records?kind=worklog'),
      ])
      return { issues, logs }
    },
  })
  const items = (report.data?.issues ?? []).filter((i) => !sprint || sprint === i.sprintId)
  const ids = new Set(items.map((i) => i.id))
  const logs = (report.data?.logs ?? []).filter((r) => r.issueId && ids.has(r.issueId))
  const totals = summarize(items, logs)
  return (
    <>
      <Results query={sprints} empty={false}>
        <label>
          {t('迭代', 'Sprint')}
          <select value={sprint} onChange={(e) => setSprint(e.target.value)}>
            <option value="">{t('整个项目', 'Entire project')}</option>
            {sprints.items.map((s) => (
              <option key={s.id} value={s.id}>
                {str(s.data.name)}
              </option>
            ))}
          </select>
        </label>
      </Results>
      <Results query={report} empty={false}>
        <div className="o-stats">
          {[
            [t('工作项', 'Issues'), totals.total],
            [t('已完成', 'Done'), totals.done],
            [t('已就绪', 'Ready'), totals.ready],
            [t('投入（分钟）', 'Logged minutes'), totals.minutes],
          ].map(([label, n], i) => (
            <div key={label} className="o-card">
              <p>{label}</p>
              <strong data-testid={i === 0 ? 'report-total' : undefined}>{n}</strong>
            </div>
          ))}
        </div>
        <div className="o-grid">
          {(['status', 'priority'] as const).map((key) => (
            <div key={key} className="o-card o-stack">
              <h2>{key === 'status' ? t('状态分布', 'By status') : t('优先级', 'By priority')}</h2>
              {totals[key].map(([label, n]) => (
                <div className="o-bar" key={label}>
                  <span>{label}</span>
                  <progress aria-label={label} value={n} max={totals.total} />
                  {n}
                </div>
              ))}
            </div>
          ))}
        </div>
        <h2>{t('投入记录', 'Work log')}</h2>
        {writable && !!items.length && (
          <form
            className="o-form"
            onSubmit={async (e) => {
              const form = e.currentTarget,
                f = fields(e)
              if (
                await save('/records', {
                  kind: 'worklog',
                  projectId: project.id,
                  issueId: text(f, 'issueId'),
                  data: { minutes: Number(text(f, 'minutes')), note: text(f, 'note') },
                })
              )
                form.reset()
            }}
          >
            <IssueSelect items={items} />
            <label>
              {t('分钟', 'Minutes')}
              <input type="number" required min="1" name="minutes" />
            </label>
            <label>
              {t('备注', 'Note')}
              <input name="note" />
            </label>
            <button type="submit" className="o-primary">
              {t('记录投入', 'Log time')}
            </button>
          </form>
        )}
        {logs.map((r) => (
          <div className="o-line o-row" key={r.id}>
            {r.issueId && <IssueLink id={r.issueId} />} {who(r.actorId)} · {Number(r.data.minutes)} min ·{' '}
            {date(r.createdAt)} {str(r.data.note)}
          </div>
        ))}
      </Results>
    </>
  )
}
