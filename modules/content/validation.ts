import { transform, transformRows } from './datasets.ts'
import { disabledVisualComponents } from '../../packages/operations/visual.ts'
import { parse } from '@openuidev/lang-core'
import { z } from 'zod'
import { type ContentDocument, visualParams } from '../../packages/contracts/visual.ts'

const label = z.string().trim().min(1)
const key = label.max(128).refine((k) => !(k in Object.prototype) && !k.includes('\0'))
const row = z.record(key, z.union([z.string(), z.number(), z.boolean(), z.null()]))
const block = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text'), text: z.string().min(1), markdown: z.boolean().optional() }),
  z.strictObject({
    type: z.literal('visual'),
    source: label,
    summary: label.max(4000),
    origin: z.enum(['analysis', 'provided', 'external', 'example']).optional(),
    period: label.max(160).optional(),
    measure: label.max(200).optional(),
  }),
])
const body = z.strictObject({
  version: z.literal(1).default(1),
  blocks: z.array(block).min(1).max(100),
  transforms: z.record(key, z.array(transform).max(12)).optional(),
  datasets: z.record(key, z.array(row).max(5000)).optional(),
})
const schema = body.extend({
  sections: z
    .array(z.strictObject({ projectId: z.uuid(), content: body }))
    .min(1)
    .max(10)
    .optional(),
})
function fail(path: string, reason: string): never {
  throw Object.assign(new Error(`${path}: ${reason}`), { statusCode: 400, code: 'INVALID_CONTENT', path })
}
const params: Parameters<typeof parse>[1] = new Map(
  Object.entries(visualParams).map(([name, names]) => [
    name,
    { params: names.map((name) => ({ name, required: false })) },
  ]),
)

// OpenUI recovers incomplete streaming input. Admit only complete, bounded trees before resolving references.
type Columns = Map<string, Set<string> | 'all'>
function validateSource(
  source: string,
  doc: ContentDocument,
  path: string,
  budget: { remaining: number },
  columns: Columns,
) {
  const statements = new Map<string, string>()
  for (const line of source.split('\n')) {
    if (!line.trim()) continue
    const match = /^\s*([a-z][a-zA-Z0-9_]*)\s*=\s*(.+?)\s*$/.exec(line)
    if (!match || statements.has(match[1]!) || match[1]! in Object.prototype)
      fail(path, 'expected unique named component')
    statements.set(match[1]!, match[2]!)
  }
  const disabled = new Set(disabledVisualComponents(process.env))
  function visit(id: string, depth: number) {
    const value = statements.get(id)
    if (!value) fail(path, 'missing, cyclic or reused component reference')
    statements.delete(id)
    let pos = 0
    function take(pattern: RegExp) {
      pattern.lastIndex = pos
      const match = pattern.exec(value!)
      if (match) pos = pattern.lastIndex
      return match?.[1]
    }
    function expect(pattern: RegExp) {
      return take(pattern) ?? fail(path, 'invalid or incomplete OpenUI expression')
    }
    function component(level: number) {
      if (level > 12 || --budget.remaining < 0) fail(path, 'component budget exceeded')
      const name = expect(/\s*([A-Z]\w*)\s*\(/y)
      const fields = visualParams[name]
      if (!fields || disabled.has(name)) fail(path, `unsupported component ${name}`)
      const args: Record<string, string> = {}
      for (const [i, field] of fields.entries()) {
        if (
          (field === 'unit' || (i >= 2 && ['DataTable', 'Timeline'].includes(name))) &&
          /^\s*\)/.test(value!.slice(pos))
        )
          break
        if (i) expect(/\s*(,)/y)
        if (field === 'children') {
          expect(/\s*(\[)/y)
          do {
            const ref = take(/\s*([a-z]\w*)/y)
            if (ref) visit(ref, level + 1)
            else component(level + 1)
          } while (take(/\s*(,)/y))
          expect(/\s*(\])/y)
        } else {
          const token = expect(/\s*("(?:[^"\\\r\n]|\\["\\/bfnrt])*"|-?\d+(?:\.\d+)?)/y)
          if (/^-?0\d/.test(token)) fail(path, 'invalid number')
          const literal = JSON.parse(token)
          if (typeof literal !== 'string' && (field !== 'value' || !Number.isFinite(literal)))
            fail(path, `expected string for ${field}`)
          args[field] = String(literal)
        }
      }
      expect(/\s*(\))/y)
      if (fields.includes('dataset')) {
        const rows = doc.datasets?.[args.dataset!]
        if (!Array.isArray(rows)) fail(path, 'unknown dataset')
        const needed = columns.get(args.dataset!) ?? new Set<string>()
        if (name === 'DataTable' || name === 'Timeline') columns.set(args.dataset!, 'all')
        else if (needed !== 'all') {
          for (const k of [args.x, args.y, args.field]) if (k !== undefined) needed.add(k)
          columns.set(args.dataset!, needed)
        }
        for (const field of [args.x, args.y, args.field])
          if (field !== undefined && rows.some((r) => !Object.hasOwn(r, field))) fail(path, 'unknown dataset field')
        if (!['DataTable', 'Timeline'].includes(name) && args.y !== undefined && rows.length > 1000)
          fail(path, 'aggregate before plotting more than 1000 points')
      }
    }
    component(depth)
    if (pos !== value.length) fail(path, 'unexpected trailing expression')
  }
  visit('root', 1)
  if (statements.size) fail(path, 'unreachable statement')
  const result = parse(source, params)
  if (
    !result.root ||
    result.root.partial ||
    result.root.hasDynamicProps ||
    result.meta.incomplete ||
    result.meta.errors?.length ||
    result.meta.unresolved.length ||
    result.meta.orphaned.length
  )
    fail(path, 'expected a complete static tree')
}
export function parseContent(input: unknown): ContentDocument {
  const json = JSON.stringify(input) ?? ''
  if (json.includes('\\u0000')) fail('content', 'NUL is not supported')
  if (Buffer.byteLength(json) > 1048576) fail('content', 'document exceeds 1 MiB')
  const result = schema.safeParse(input)
  if (!result.success) {
    const issue = result.error.issues[0]!
    fail(issue.path.join('.') || 'content', issue.message)
  }
  const budget = { remaining: 300 }
  const { sections, ...main } = result.data
  const doc = normalize(main, budget)
  if (sections)
    doc.sections = sections.map(({ projectId, content }) => ({ projectId, content: normalize(content, budget) }))
  const parts = [doc, ...(doc.sections ?? []).map((s) => s.content)]
  if (
    parts.reduce((sum, d) => sum + d.blocks.length, 0) > 100 ||
    parts.reduce((sum, d) => sum + Object.keys(d.datasets ?? {}).length, 0) > 20 ||
    Buffer.byteLength(JSON.stringify(doc)) > 1048576
  )
    fail('content', 'combined report budget exceeded')
  return doc
}
function normalize({ transforms, ...data }: z.infer<typeof body>, budget: { remaining: number }): ContentDocument {
  const doc = data as ContentDocument
  for (const [name, steps] of Object.entries(transforms ?? {})) {
    const rows = doc.datasets?.[name]
    if (!rows) fail(`transforms.${name}`, 'unknown dataset')
    try {
      doc.datasets![name] = transformRows(rows, steps)
    } catch {
      fail(`transforms.${name}`, 'invalid data operation')
    }
  }
  if (Buffer.byteLength(JSON.stringify(doc)) > 1048576) fail('content', 'transformed content exceeds budget')
  if (Object.keys(doc.datasets ?? {}).length > 20) fail('datasets', 'too many datasets')
  const columns: Columns = new Map()
  for (const [i, b] of doc.blocks.entries())
    if (b.type === 'visual') validateSource(b.source, doc, `blocks.${i}.source`, budget, columns)
  for (const [name, rows] of Object.entries(doc.datasets ?? {})) {
    const needed = columns.get(name)
    if (!needed) delete doc.datasets![name]
    else if (needed !== 'all')
      for (const row of rows) for (const k of Object.keys(row)) if (!needed.has(k)) delete row[k]
  }
  return doc
}
export function contentSummary(document: ContentDocument) {
  return document.blocks
    .map((b) => (b.type === 'text' ? b.text : b.summary))
    .join('\n\n')
    .slice(0, 16000)
}

export function projectContent(document: ContentDocument): ContentDocument {
  const disabled =
    process.env.KOI_VISUAL_DISABLED_COMPONENTS?.split(',')
      .map((s) => s.trim())
      .filter(Boolean) ?? []
  const used = new Set<string>()
  const blocks = document.blocks.map((block): ContentDocument['blocks'][number] => {
    if (block.type === 'text')
      return process.env.KOI_VISUAL_MARKDOWN === '0' ? { type: 'text', text: block.text } : block
    const fallback = { type: 'text' as const, text: block.summary }
    if (process.env.KOI_VISUAL_RENDER === '0' || (document.version ?? 1) !== 1) return fallback
    if (
      disabled.length &&
      Array.from(block.source.matchAll(/\b([A-Z]\w*)\s*\(/g)).some((m) => disabled.includes(m[1]!))
    )
      return fallback
    for (const name of Object.keys(document.datasets ?? {}))
      if (block.source.includes(JSON.stringify(name))) used.add(name)
    return block
  })
  return {
    ...document,
    ...(document.sections
      ? { sections: document.sections.map((s) => ({ ...s, content: projectContent(s.content) })) }
      : {}),
    blocks,
    ...(document.datasets
      ? { datasets: Object.fromEntries(Object.entries(document.datasets).filter(([id]) => used.has(id))) }
      : {}),
    ...(process.env.KOI_VISUAL_INTERACTION === '0' ? { interactive: false } : {}),
  }
}
