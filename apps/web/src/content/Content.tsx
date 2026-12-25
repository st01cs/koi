import { useQuery } from '@tanstack/react-query'
import type { Client } from '../../../../packages/sdk/index.ts'
import { Component, lazy, Suspense, type ReactNode, useEffect, useRef, useState } from 'react'
import { Copy, Maximize2, Minimize2, PanelRightOpen, X } from 'lucide-react'
import type { ContentDocument } from '../../../../packages/contracts/visual.ts'
import type { Actor, Project, RecordItem } from '../../../../packages/sdk/index.ts'
import { useText } from '../ui.tsx'
import './content.css'

const Visual = lazy(() => import('./Visual.tsx'))
const Markdown = lazy(() => import('./Markdown.tsx'))
export type Actions = {
  link?:
    | undefined
    | { id: string; room?: string; issue?: string; space: string | undefined; project?: string | null | undefined }
  follow?: ((prompt: string) => void) | undefined
  open?: ((id: string) => void) | undefined
  issueIds?: string[]
  participants?: Actor[]
  projects?: Project[]
  records?: RecordItem[]
}
type VisualBlock = Extract<ContentDocument['blocks'][number], { type: 'visual' }>
class Boundary extends Component<{ children: ReactNode; fallback: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}
export function CopyButton({ text, testId }: { text: string; testId: string }) {
  const t = useText(),
    [status, set] = useState('')
  useEffect(() => {
    if (status) {
      const id = setTimeout(() => set(''), 2000)
      return () => clearTimeout(id)
    }
  }, [status])
  return (
    <button
      type="button"
      className="w-btn flat"
      data-testid={testId}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          set(t('已复制', 'Copied'))
        } catch {
          set(t('复制失败', 'Copy failed'))
        }
      }}
    >
      <Copy size={14} />
      <span role="status">
        {status || (testId === 'visual-copy-link' ? t('复制链接', 'Copy link') : t('复制', 'Copy'))}
      </span>
    </button>
  )
}
function Report({ block, doc, actions }: { block: VisualBlock; doc: ContentDocument; actions: Actions }) {
  const t = useText(),
    [mode, setMode] = useState<'inline' | 'side' | 'full'>('inline'),
    [width, resize] = useState(640),
    [visible, load] = useState(false),
    [opened, remember] = useState(false)
  const host = useRef<HTMLDivElement>(null),
    panel = useRef<HTMLElement>(null),
    trigger = useRef<HTMLButtonElement>(null)
  const expanded = mode !== 'inline'
  const preview =
    (block.source.match(/\b\w+Chart\s*\(/g)?.length ?? 0) > 2 ||
    (block.source.match(/\bSection\s*\(/g)?.length ?? 0) > 1
  useEffect(() => {
    const el = host.current
    if (!el || !window.IntersectionObserver) {
      load(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          load(true)
          observer.disconnect()
        }
      },
      { rootMargin: '240px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  function close() {
    setMode('inline')
    requestAnimationFrame(() => {
      if (host.current) host.current.style.minHeight = ''
      trigger.current?.focus({ preventScroll: true })
    })
  }
  useEffect(() => {
    if (!expanded) return
    const el = panel.current
    el?.showPopover?.()
    el?.focus()
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    }
    window.addEventListener('keydown', handleEscape, true)
    return () => {
      window.removeEventListener('keydown', handleEscape, true)
      if (el?.matches(':popover-open')) el.hidePopover()
    }
  }, [expanded])
  const origin = {
    analysis: t('分析', 'Analysis'),
    example: t('示例', 'Example'),
    external: t('外部来源', 'External source'),
    provided: t('用户提供', 'User provided'),
  }[block.origin ?? 'analysis']
  const fallback = <small>{t('仅显示摘要', 'Summary only')}</small>
  return (
    <div ref={host} className="vc-host" data-testid="visual-block">
      <div className="vc-tools">
        <strong>{block.summary}</strong>
        <CopyButton text={block.summary} testId="visual-copy-summary" />
        <button
          type="button"
          className="w-btn"
          data-testid="visual-expand"
          ref={trigger}
          aria-expanded={expanded}
          onClick={() => {
            if (host.current) host.current.style.minHeight = `${host.current.offsetHeight}px`
            remember(true)
            setMode('side')
          }}
        >
          <PanelRightOpen size={15} />
          {t('展开', 'Expand')}
        </button>
      </div>
      <section
        ref={panel}
        tabIndex={-1}
        aria-label={block.summary}
        popover={expanded ? 'manual' : undefined}
        className={`vc-panel vc-${mode}`}
        data-testid={expanded ? 'visual-viewer' : undefined}
        style={mode === 'side' ? { width } : undefined}
      >
        {expanded && (
          <header className="vc-tools">
            <strong>{block.summary}</strong>
            {mode === 'side' && (
              <input
                type="range"
                aria-label={t('侧栏宽度', 'Panel width')}
                min={400}
                max={1140}
                value={width}
                onChange={(e) => resize(Number(e.target.value))}
              />
            )}
            <button
              className="w-btn"
              type="button"
              data-testid="visual-maximize"
              aria-label={mode === 'side' ? t('最大化', 'Maximize') : t('恢复', 'Restore')}
              onClick={() => setMode(mode === 'side' ? 'full' : 'side')}
            >
              {mode === 'side' ? <Maximize2 size={16} /> : <Minimize2 size={16} />}
            </button>
            <button
              className="w-btn"
              type="button"
              data-testid="visual-close"
              aria-label={t('返回消息', 'Return to message')}
              onClick={close}
            >
              <X size={16} />
            </button>
          </header>
        )}
        <div className="vc-meta">
          <span>{origin}</span>
          {block.period && <span>{block.period}</span>}
          {block.measure && <span>{block.measure}</span>}
        </div>
        {(opened || (!preview && visible)) && (
          <div hidden={preview && !expanded}>
            <Boundary fallback={fallback}>
              <Suspense fallback={<small role="status">{t('加载中…', 'Loading…')}</small>}>
                <Visual
                  key={String(doc.interactive !== false)}
                  source={block.source}
                  doc={doc}
                  actions={{
                    ...actions,
                    follow: actions.follow
                      ? (prompt) => {
                          if (expanded) close()
                          actions.follow?.(`${block.summary}\n${prompt}`)
                        }
                      : undefined,
                  }}
                />
              </Suspense>
            </Boundary>
          </div>
        )}
      </section>
    </div>
  )
}
function InternalLink({ link }: { link: NonNullable<Actions['link']> }) {
  const ref = useRef<HTMLDivElement>(null)
  const url = new URL('/', location.origin)
  if (link.space) url.searchParams.set('space', link.space)
  if (link.project) url.searchParams.set('project', link.project)
  url.searchParams.set('view', link.room ? 'messages' : 'board')
  if (link.issue) url.searchParams.set('issue', link.issue)
  url.hash = `report=${link.id}${link.room ? `&room=${link.room}` : ''}`
  useEffect(() => {
    if (new URLSearchParams(location.hash.slice(1)).get('report') === link.id)
      ref.current?.scrollIntoView({ block: 'center' })
  }, [link.id])
  return (
    <div ref={ref}>
      <CopyButton testId="visual-copy-link" text={url.href} />
    </div>
  )
}
type Props = Actions & { content: unknown; children: ReactNode; deferred?: boolean | undefined; client?: Client }
function Deferred({ link, client, children, ...rest }: Props & { link: NonNullable<Actions['link']>; client: Client }) {
  const t = useText()
  const path = link.room ? `/conversations/${link.room}/messages/${link.id}/content` : `/records/${link.id}/content`
  const [enabled, set] = useState(false)
  const query = useQuery({
    queryKey: [client.workspace, path],
    refetchInterval: (q) => (q.state.data?.sections ? 5000 : false),
    queryFn: () => client.get<ContentDocument>(path),
    gcTime: 0,
    retry: false,
    enabled,
  })
  if (query.isSuccess)
    return (
      <Content {...rest} link={link} content={query.data}>
        {children}
      </Content>
    )
  return (
    <div>
      <InternalLink link={link} />
      {children}
      <button
        type="button"
        className="w-btn"
        disabled={query.isFetching}
        onClick={() => (enabled ? void query.refetch() : set(true))}
      >
        {query.isError ? t('重新加载报告', 'Retry report') : t('加载完整报告', 'Load full report')}
      </button>
    </div>
  )
}
export function Content({ content, children, deferred, client, ...actions }: Props) {
  if (deferred && client && actions.link)
    return (
      <Deferred {...actions} content={content} link={actions.link} client={client}>
        {children}
      </Deferred>
    )
  const doc = content as ContentDocument | undefined
  if (!Array.isArray(doc?.blocks) || !doc.blocks.length) return children
  return (
    <div className="vc-content">
      {actions.link && <InternalLink link={actions.link} />}
      {doc.blocks.map((block, i) => {
        if (block?.type === 'visual' && typeof block.summary === 'string')
          return typeof block.source === 'string' ? (
            <Report key={`${i}:${block.source}`} block={block} doc={doc} actions={actions} />
          ) : (
            block.summary
          )
        if (block?.type !== 'text' || typeof block.text !== 'string') return null
        const plain = <div className="w-prose">{block.text}</div>
        return (
          <Boundary key={`${i}:${block.text}`} fallback={plain}>
            {block.markdown ? (
              <Suspense fallback={plain}>
                <Markdown text={block.text} />
              </Suspense>
            ) : (
              plain
            )}
          </Boundary>
        )
      })}
      {doc.sections?.map((s, i) => (
        <section key={`${s.projectId}:${i}`} className="vc-Card">
          <Content content={s.content} {...actions} link={undefined}>
            {null}
          </Content>
        </section>
      ))}
    </div>
  )
}
