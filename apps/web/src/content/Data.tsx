import { createContext, lazy, Suspense, useContext, useState } from 'react'
import type { ContentDocument, VisualRow } from '../../../../packages/contracts/visual.ts'
import { useText } from '../ui.tsx'
import { CopyButton, type Actions } from './Content.tsx'
const Chart = lazy(() => import('./Chart.tsx'))
export type Filter = { dataset: string; field: string; value: string; mode: 'search' | 'select' | 'point' }
export const ReportState = createContext<{
  doc: ContentDocument
  actions: Actions
  filters: Filter[]
  change: (filter: Filter) => void
}>(null!)

function Table({ rows, fields }: { rows: VisualRow[]; fields: string[] }) {
  const t = useText(),
    [page, go] = useState(0),
    [sort, order] = useState({ key: '', direction: 1 })
  const start = Math.min(page, Math.max(0, Math.ceil(rows.length / 10) - 1)) * 10
  const sorted = sort.key
    ? rows.toSorted((a, b) => {
        const left = a[sort.key],
          right = b[sort.key]
        return (
          sort.direction *
          (typeof left === 'number' && typeof right === 'number'
            ? left - right
            : String(left).localeCompare(String(right), undefined, { numeric: true }))
        )
      })
    : rows
  const visible = sorted.slice(start, start + 10)
  const copy = [fields, ...visible.map((row) => fields.map((k) => row[k]))]
    .map((row) =>
      row
        .map((cell) =>
          String(cell ?? '—')
            .replace(/[\r\n\t]/g, ' ')
            .replace(/^(?=\s*[=+@-])/u, typeof cell === 'string' ? "'" : ''),
        )
        .join('\t'),
    )
    .join('\n')
  return (
    <>
      <div className="vc-scroll">
        <table>
          <thead>
            <tr>
              {fields.map((key) => (
                <th key={key} aria-sort={sort.key !== key ? 'none' : sort.direction === 1 ? 'ascending' : 'descending'}>
                  <button
                    type="button"
                    onClick={() => {
                      go(0)
                      order({ key, direction: sort.key === key ? -sort.direction : 1 })
                    }}
                  >
                    {key} {sort.key === key ? (sort.direction === 1 ? '↑' : '↓') : '↕'}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((row, i) => (
              <tr key={`${start + i}:${row[fields[0]!]}`}>
                {fields.map((key) => (
                  <td key={key}>{String(row[key] ?? '—')}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="vc-tools">
        <small>
          {start + 1}–{start + visible.length} / {rows.length}
        </small>
        {rows.length > 10 && (
          <>
            <button type="button" className="w-btn" disabled={!start} onClick={() => go(start / 10 - 1)}>
              {t('上一页', 'Previous')}
            </button>
            <button
              type="button"
              className="w-btn"
              disabled={start + 10 >= rows.length}
              onClick={() => go(start / 10 + 1)}
            >
              {t('下一页', 'Next')}
            </button>
          </>
        )}
        <CopyButton testId="visual-copy" text={copy} />
      </div>
    </>
  )
}
export function Input({
  kind,
  label,
  dataset,
  field,
}: {
  kind: string
  label: string
  dataset: string
  field: string
}) {
  const { doc, filters, change } = useContext(ReportState),
    t = useText()
  if (doc.interactive === false) return null
  const options = [...new Set(doc.datasets?.[dataset]?.map((row) => String(row[field])))]
  const value = filters.find((f) => f.dataset === dataset && f.field === field)?.value ?? ''
  const set = (v: string) => change({ dataset, field, value: v, mode: kind === 'Search' ? 'search' : 'select' })
  if (kind === 'Search')
    return (
      <label>
        {label}
        <input type="search" value={value} onChange={(e) => set(e.target.value)} />
      </label>
    )
  if (kind === 'Toggle')
    return (
      <label>
        <input type="checkbox" checked={!!value} onChange={(e) => set(e.target.checked ? 'true' : '')} />
        {label}
      </label>
    )
  if (kind === 'SegmentedControl' && options.length <= 10)
    return (
      <div className="vc-tools">
        {label}
        {options.map((v) => (
          <button
            type="button"
            key={v}
            className="w-btn"
            aria-pressed={value === v}
            onClick={() => set(v === value ? '' : v)}
          >
            {v}
          </button>
        ))}
      </div>
    )
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => set(e.target.value)}>
        <option value="">{t('全部', 'All')}</option>
        {options.map((v) => (
          <option key={v}>{v}</option>
        ))}
      </select>
    </label>
  )
}
export function Data({
  kind,
  title,
  dataset,
  x,
  y,
}: {
  kind: string
  title: string
  dataset: string
  x: string
  y: string
}) {
  const { doc, filters, change } = useContext(ReportState),
    t = useText(),
    [table, toggle] = useState(false)
  const data = doc.datasets?.[dataset]
  if (!Array.isArray(data)) return <small>{t('数据不可用', 'Data unavailable')}</small>
  const fields = kind === 'DataTable' || !x || !y ? Array.from(new Set(data.flatMap((row) => Object.keys(row)))) : []
  x = x || fields[0] || ''
  y = y || fields[1] || ''
  const timeline = kind === 'Timeline',
    chart = kind !== 'DataTable' && !timeline
  const selected = filters.find((f) => f.dataset === dataset && f.field === x && f.mode === 'point')?.value
  const pick = (value: string) => change({ dataset, field: x, value: selected === value ? '' : value, mode: 'point' })
  const active = filters.filter((f) => f.dataset === dataset && !(chart && f.field === x && f.mode === 'point'))
  const rows = data.filter((row) =>
    active.every((f) =>
      f.mode === 'search'
        ? String(row[f.field]).toLowerCase().includes(f.value.toLowerCase())
        : String(row[f.field]) === f.value,
    ),
  )
  const points = rows.slice(0, 1000)
  const invalid =
    chart &&
    points.some(
      (r) =>
        typeof r[y] !== 'number' ||
        (kind === 'ScatterChart' && typeof r[x] !== 'number') ||
        ((kind === 'PieChart' || kind === 'DonutChart') && Number(r[y]) < 0),
    )
  return (
    <section className="vc-data">
      <div className="vc-tools">
        <strong>{title}</strong>
        {chart && (
          <button
            type="button"
            data-testid="visual-table"
            className="w-btn"
            aria-pressed={table}
            onClick={() => toggle(!table)}
          >
            {table ? t('图表', 'Chart') : t('表格', 'Table')}
          </button>
        )}
      </div>
      {!rows.length ? (
        <small>{t('暂无数据', 'No data')}</small>
      ) : timeline ? (
        <ol>
          {rows.slice(0, 10).map((row, i) => (
            <li key={`${row[x]}:${i}`}>
              <small>{row[x]}</small> · {String(row[y])}
            </li>
          ))}
          {rows.length > 10 && <li>10 / {rows.length}</li>}
        </ol>
      ) : !chart ? (
        <Table fields={fields} rows={rows} />
      ) : (
        <>
          {points.length < rows.length && (
            <small>
              {t('仅展示前 1,000 项', 'Showing first 1,000')} / {rows.length}
            </small>
          )}
          {table || invalid ? (
            <Table fields={[...new Set([x, y])]} rows={points} />
          ) : (
            <>
              <small>
                {x} · {y}
              </small>
              <Suspense fallback={<small>{t('加载图表…', 'Loading chart…')}</small>}>
                <Chart {...{ kind, title, x, y, rows: points, pick, selected }} />
              </Suspense>
              <div className="vc-points">
                {points.map((row, i) => (
                  <button
                    type="button"
                    key={`${row[x]}:${i}`}
                    className="w-btn"
                    disabled={doc.interactive === false}
                    data-testid="visual-select"
                    aria-pressed={selected === String(row[x])}
                    onClick={() => pick(String(row[x]))}
                  >
                    {String(row[x])} <b>{String(row[y])}</b>
                  </button>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </section>
  )
}
