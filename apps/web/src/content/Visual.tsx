import { createLibrary, createParser, defineComponent, Renderer, type ElementNode } from '@openuidev/react-lang'
import { useContext, useMemo, useState, type ReactNode } from 'react'
import { z } from 'zod'
import { type ContentDocument, visualParams } from '../../../../packages/contracts/visual.ts'
import { Current, useText } from '../ui.tsx'
import type { Actions } from './Content.tsx'
import { Data, Input, ReportState, type Filter } from './Data.tsx'

function Reference({ kind, id }: { kind: string; id: string }) {
  const scope = useContext(Current),
    { actions, doc } = useContext(ReportState),
    t = useText()
  const issue = scope?.issues.find((i) => i.id === id || i.key === id)
  const participant = (scope?.actors ?? actions.participants)?.find((a) => a.id === id)
  const project = scope?.project.id === id ? scope.project : actions.projects?.find((p) => p.id === id)
  const unavailable = <small>{t('引用不可用', 'Reference unavailable')}</small>
  if (kind === 'ParticipantRef') return participant ? <span className="vc-badge">{participant.name}</span> : unavailable
  if (kind === 'ProjectRef') return project ? <strong>{project.name}</strong> : unavailable
  if (kind === 'StatusBadge')
    return issue ? (
      <span className="vc-badge">
        {t('当前', 'Current')} · {issue.status}
      </span>
    ) : (
      unavailable
    )
  if (kind === 'DeliveryRef' || kind === 'EvidenceRef') {
    const record = actions.records?.find((r) => r.id === id)
    if (!record) return unavailable
    if (kind === 'DeliveryRef' && record.kind === 'submission' && typeof record.data.summary === 'string')
      return (
        <details>
          <summary>{t('交付', 'Delivery')}</summary>
          {record.data.summary}
        </details>
      )
    if (kind === 'EvidenceRef' && record.kind === 'verification' && Array.isArray(record.data.evidence))
      return (
        <details>
          <summary>{t('验证证据', 'Evidence')}</summary>
          {record.data.evidence.filter((item) => typeof item === 'string').join(' · ')}
        </details>
      )
    return unavailable
  }
  if (!issue && !actions.issueIds?.includes(id)) return unavailable
  const open = actions.open ?? scope?.openIssue
  const link = (
    <button
      type="button"
      className="w-btn"
      disabled={!open || doc.interactive === false}
      onClick={() => open?.(issue?.id ?? id)}
    >
      {issue ? `${issue.key} · ${issue.title}` : id}
      {issue && kind === 'WorkItemCard' && (
        <small>
          {t('当前', 'Current')} · {issue.status}
        </small>
      )}
    </button>
  )
  return kind === 'WorkItemList' ? (
    <ul>
      <li>{link}</li>
    </ul>
  ) : (
    link
  )
}
function Layout({
  kind,
  title,
  nodes,
  render,
}: {
  kind: string
  title: string
  nodes: ElementNode[]
  render: (node: unknown) => ReactNode
}) {
  const [tab, setTab] = useState(0)
  if (kind === 'Tabs')
    return (
      <section>
        <strong>{title}</strong>
        <div className="vc-tools">
          {nodes.map((node, i) => (
            <button
              type="button"
              className="w-btn"
              key={node.componentId}
              aria-pressed={i === tab}
              onClick={() => setTab(i)}
            >
              {String(node.props.title ?? node.props.label ?? i + 1)}
            </button>
          ))}
        </div>
        {render(nodes[tab])}
      </section>
    )
  if (kind === 'Accordion')
    return (
      <details>
        <summary>{title}</summary>
        {render(nodes)}
      </details>
    )
  return (
    <div className={`vc-${kind}`}>
      {title && <h3>{title}</h3>}
      {render(nodes)}
    </div>
  )
}
function Follow({ prompt }: { prompt: string }) {
  const { actions, filters, doc } = useContext(ReportState),
    t = useText()
  if (!actions.follow || doc.interactive === false) return null
  return (
    <button
      type="button"
      className="w-btn"
      data-testid="visual-follow"
      onClick={() => actions.follow?.([prompt, ...filters.map((f) => `${f.field}: ${f.value}`)].join('\n'))}
    >
      {t('追问', 'Follow up')} · {prompt}
    </button>
  )
}
function schema(field: string, kind: string) {
  if (field === 'children') return z.array(z.unknown())
  if (field === 'value') return z.union([z.number(), z.string()])
  if (field === 'unit' || (['DataTable', 'Timeline'].includes(kind) && ['x', 'y'].includes(field)))
    return z.string().optional()
  return z.string()
}
const components = Object.entries(visualParams).map(([name, fields]) =>
  defineComponent({
    name,
    description: name,
    props: z.object(Object.fromEntries(fields.map((field) => [field, schema(field, name)]))),
    component: ({ props, renderNode }) => {
      const {
        title = '',
        label = '',
        text = '',
        value = '',
        unit = '',
        dataset = '',
        x = '',
        y = '',
        field = '',
        id = '',
        prompt = '',
      } = props as Record<string, string>
      if (fields.includes('children'))
        return <Layout kind={name} title={title} nodes={props.children as ElementNode[]} render={renderNode} />
      if (fields.includes('field')) return <Input kind={name} {...{ label, dataset, field }} />
      if (fields.includes('dataset')) return <Data kind={name} {...{ title, dataset, x, y }} />
      if (fields.includes('id')) return <Reference kind={name} id={id} />
      switch (name) {
        case 'Text':
          return <div className="w-prose">{text}</div>
        case 'Heading':
          return <h3>{text}</h3>
        case 'Divider':
          return <hr />
        case 'Callout':
          return <aside className="vc-callout">{text}</aside>
        case 'Badge':
          return <span className="vc-badge">{text}</span>
        case 'Metric':
          return (
            <div className="vc-metric">
              <small>{label}</small>
              <div>
                <b>{value}</b> {unit}
              </div>
            </div>
          )
        case 'Progress':
          return (
            <label>
              {label} · {value}
              {unit}
              <progress value={Number(value)} max={100} />
            </label>
          )
        case 'KeyValue':
          return (
            <div className="vc-tools">
              <span>{label}</span>
              <strong>
                {value} {unit}
              </strong>
            </div>
          )
        case 'FollowUp':
          return <Follow prompt={prompt} />
        default:
          return null
      }
    },
  }),
)
const library = createLibrary({ components, root: 'Stack' })
const parser = createParser(library.toJSONSchema(), 'Stack')
export default function Visual({ source, doc, actions }: { source: string; doc: ContentDocument; actions: Actions }) {
  const t = useText(),
    [filters, set] = useState<Filter[]>([])
  const valid = useMemo(() => {
    const result = parser.parse(source)
    return (
      result.root &&
      !result.root.partial &&
      !result.root.hasDynamicProps &&
      !result.meta.incomplete &&
      !result.meta.errors?.length &&
      !result.meta.unresolved.length &&
      !result.meta.orphaned.length &&
      !result.queryStatements?.length &&
      !result.mutationStatements?.length
    )
  }, [source])
  if (!valid) return <small>{t('仅显示摘要', 'Summary only')}</small>
  function change(next: Filter) {
    if (doc.interactive === false) return
    set((old) => {
      const rest = old.filter((f) => f.dataset !== next.dataset || f.field !== next.field)
      return next.value ? [...rest, next] : rest
    })
  }
  return (
    <ReportState.Provider value={{ doc, actions, filters, change }}>
      {filters.length > 0 && (
        <div className="vc-tools" role="status">
          {filters.map((f) => (
            <span className="vc-badge" key={JSON.stringify([f.dataset, f.field])}>
              {f.field} · {f.value}
            </span>
          ))}
          <button type="button" className="w-btn" data-testid="visual-clear" onClick={() => set([])}>
            {t('清除筛选', 'Clear filters')}
          </button>
        </div>
      )}
      <Renderer response={source} library={library} isStreaming={false} />
    </ReportState.Provider>
  )
}
