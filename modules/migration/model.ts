import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { parse } from 'csv-parse'
import { z } from 'zod'

const text = z.string().trim().min(1).max(256)
const dictionary = z.record(text, text).default({})
export const mapping = z
  .object({
    fields: dictionary,
    types: dictionary,
    statuses: dictionary,
    identities: z.record(text, z.uuid()).default({}),
  })
  .strict()
export const botMapping = mapping
  .extend({
    identities: z.record(text, z.uuid().toLowerCase()).default({}),
    draftBots: z.record(text, z.strictObject({ name: text.max(140), username: text })).optional(),
  })
  .refine(
    ({ identities, draftBots }) => !Object.keys(draftBots ?? {}).some((id) => Object.hasOwn(identities, id)),
    'Cannot map and create a Bot for the same Jira identity',
  )
export type Mapping = z.infer<typeof botMapping>
export type Source = 'cloud' | 'dc'
export type Options = { url: string; mapping: Mapping; statuses: string[]; botModel?: boolean; draftIds?: string[] }
export type Fields = Record<string, unknown>
export type Origin = { id: string; name: string; actorId: string | null; draft?: true }
export type Related = {
  kind: 'comment' | 'history' | 'worklog' | 'release' | 'sprint'
  id: string
  data: Fields & { author?: Origin | null }
}
export type Attachment = {
  id: string
  name: string
  mime: string
  size: number | null
  author: Origin | null
  created: string | null
}
export type Ticket = {
  id: string
  key: string
  url: string
  title: string
  description: string
  type: string
  status: string
  priority: string
  labels: string[]
  created: string | null
  updated: string | null
  parent: string
  blockedBy: string[]
  blocks: string[]
  reporter: Origin | null
  assignee: Origin | null
  extra: Fields
  records: Related[]
  files: Attachment[]
  warnings: string[]
}
export class ImportError extends Error {
  constructor(
    message: string,
    readonly retryAfter = 0,
  ) {
    super(message)
  }
}
export function digest(value: unknown) {
  const body = JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  )
  return createHash('sha256').update(body).digest('hex')
}
export function object(v: unknown): Fields {
  return v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v)) : {}
}
export function list(v: unknown): unknown[] {
  return Array.isArray(v) ? v : v == null || v === '' ? [] : [v]
}
export function str(v: unknown): string {
  if (typeof v === 'string' || typeof v === 'number') return String(v).trim()
  const f = object(v)
  return strScalar(f.name ?? f.value ?? f.key ?? f.displayName ?? f.id)
}
function strScalar(v: unknown) {
  return typeof v === 'string' || typeof v === 'number' ? String(v).trim() : ''
}
function get(map: Record<string, string>, key: string) {
  return Object.hasOwn(map, key) ? map[key] : undefined
}
function words(v: unknown) {
  return list(v).flatMap((x) =>
    str(x)
      .split(/[,;]+/)
      .map((s) => s.trim())
      .filter(Boolean),
  )
}
function body(v: unknown, depth = 0): string {
  if (typeof v === 'string') return v
  if (depth > 40) return ''
  const node = object(v),
    attrs = object(node.attrs)
  if (node.type === 'hardBreak') return '\n'
  if (node.type === 'mention') return str(attrs.text)
  if (node.type === 'inlineCard') return str(attrs.url)
  let content =
    typeof node.text === 'string'
      ? node.text
      : list(node.content)
          .map((c) => body(c, depth + 1))
          .join('')
  for (const mark of list(node.marks).map(object)) {
    if (mark.type === 'strong') content = `**${content}**`
    if (mark.type === 'em') content = `*${content}*`
    if (mark.type === 'code') content = '`' + content + '`'
    const href = str(object(mark.attrs).href)
    if (mark.type === 'link' && /^https?:\/\//i.test(href)) content = `[${content}](${href})`
  }
  if (node.type === 'heading') content = '#'.repeat(Math.min(6, Math.max(1, Number(attrs.level) || 1))) + ' ' + content
  if (node.type === 'listItem') content = '- ' + content
  if (node.type === 'codeBlock') content = '```\n' + content + '\n```\n'
  return content + (node.type === 'paragraph' || node.type === 'heading' ? '\n' : '')
}
const aliases: Record<string, string> = {
  'issue key': 'key',
  'issue id': 'id',
  'issue type': 'type',
  issuetype: 'type',
  summary: 'title',
  'parent id': 'parent',
  'parent key': 'parent',
  'parent issue key': 'parent',
  'epic link': 'parent',
  'custom field (epic link)': 'parent',
  'custom field (sprint)': 'sprint',
  'fix version/s': 'versions',
  'fix version': 'versions',
  fixversions: 'versions',
  release: 'versions',
  'component/s': 'components',
  component: 'components',
  label: 'labels',
  comments: 'comment',
  'inward issue link (blocks)': 'blockedby',
  'outward issue link (blocks)': 'blocks',
  'blocked by': 'blockedby',
  'issue url': 'url',
  'assignee id': 'assigneeid',
  'reporter id': 'reporterid',
  'issue links': 'links',
  问题关键字: 'key',
  问题键: 'key',
  摘要: 'title',
  描述: 'description',
  问题类型: 'type',
  状态: 'status',
  优先级: 'priority',
  经办人: 'assignee',
  报告人: 'reporter',
  评论: 'comment',
  创建: 'created',
  更新: 'updated',
  标签: 'labels',
  附件: 'attachment',
}
const known = new Set(
  'key id type title description parent status priority resolution labels components sprint versions assignee assigneeid reporter reporterid created updated url blocks blockedby links comment attachment project project key'.split(
    ' ',
  ),
)
function column(raw: string, config: Mapping) {
  const name = get(config.fields, raw) ?? raw
  const lower = name.toLowerCase()
  return get(aliases, lower) ?? (known.has(lower) ? lower : name)
}
function identity(options: Options, value: unknown, id?: unknown): Origin | null {
  const user = object(value)
  const ref = str(id) || str(user.accountId ?? user.key ?? user.name ?? value)
  if (!ref) return null
  const name = str(user.displayName ?? value) || ref
  const displayOnly = typeof value === 'object' && !str(id) && !str(user.accountId ?? user.key ?? user.name)
  if (options.botModel && (displayOnly || user.active === false || user.deleted === true))
    return { id: ref, name, actorId: null }
  const actorId = get(options.mapping.identities, ref) ?? null
  if (
    options.botModel &&
    (Object.hasOwn(options.mapping.draftBots ?? {}, ref) || (actorId && options.draftIds?.includes(actorId)))
  )
    return { id: ref, name, actorId, draft: true }
  return { id: ref, name, actorId }
}

export function origins(t: Ticket) {
  return [t.reporter, t.assignee, ...t.records.map((r) => r.data.author), ...t.files.map((f) => f.author)].filter(
    (o): o is Origin => !!o,
  )
}

export function attributionConflict(previous: Ticket, next: Ticket) {
  const confirmed = new Map(
    origins(previous)
      .filter((o) => o.actorId)
      .map((o) => [o.id, o.actorId]),
  )
  return origins(next).some((o) => confirmed.has(o.id) && confirmed.get(o.id) !== o.actorId)
}

export function ticket(fields: Fields, options: Options): Ticket {
  const { mapping: config, statuses } = options
  const warnings: string[] = [],
    records: Related[] = [],
    files: Attachment[] = []
  const key = str(fields.key),
    title = str(fields.title)
  function date(v: unknown, field: string) {
    if (!v) {
      warnings.push(`${field}: missing`)
      return null
    }
    const raw = str(v).replace(/^(\d{1,2})\/([A-Za-z]{3})\/(\d{2,4})/, '$1 $2 $3')
    const ms = Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/i.test(raw) ? raw : raw.includes('T') ? raw + 'Z' : raw + ' UTC')
    if (!Number.isFinite(ms)) {
      warnings.push(`${field}: invalid date`)
      return null
    }
    return new Date(ms).toISOString()
  }
  const original = str(fields.status),
    type = str(fields.type) || 'Task'
  const translated = get(config.statuses, original) ?? original
  const status =
    statuses.find((s) => s.toLowerCase() === translated.toLowerCase()) ??
    (/^(closed|resolved|已完成|已关闭)$/i.test(translated) && statuses.includes('Done') ? 'Done' : '')
  const fallback = statuses.includes('To Do') ? 'To Do' : (statuses[0] ?? 'To Do')
  if (!status) warnings.push(`status: ${original || 'missing'} → ${fallback}`)
  const priority = str(fields.priority)
  const priorities: Record<string, string> = {
    highest: 'Urgent',
    critical: 'Urgent',
    blocker: 'Urgent',
    urgent: 'Urgent',
    high: 'High',
    major: 'High',
    medium: 'Medium',
    normal: 'Medium',
    low: 'Low',
    minor: 'Low',
    lowest: 'Low',
    trivial: 'Low',
    none: 'None',
  }
  const mappedPriority = get(priorities, priority.toLowerCase())
  if (priority && !mappedPriority) warnings.push(`priority: ${priority} → Medium`)
  const extra: Fields = {
    status: original,
    type,
    priority,
    resolution: str(fields.resolution),
    components: words(fields.components),
    project: str(object(fields.project).key ?? fields['Project key'] ?? fields.project) || key.split('-')[0],
    links: list(fields.links),
    custom: Object.fromEntries(Object.entries(fields).filter(([k]) => !known.has(k))),
  }
  if (typeof fields.description === 'object' && fields.description) extra.description = fields.description
  const blockedBy = words(fields.blockedby),
    blocks = words(fields.blocks)
  for (const item of list(fields.links).map(object)) {
    if (str(item.type).toLowerCase() === 'blocks') {
      if (item.inwardIssue) blockedBy.push(str(item.inwardIssue))
      if (item.outwardIssue) blocks.push(str(item.outwardIssue))
    }
  }
  const add = (kind: Related['kind'], id: string, data: Fields) => records.push({ kind, id: id || digest(data), data })
  const comments = new Map<string, number>()
  for (const value of list(fields.comment)) {
    const comment = object(value)
    const parts = typeof value === 'string' ? value.match(/^([^;]+);([^;]+);([\s\S]*)$/) : null
    const raw = parts?.[3] ?? comment.body ?? value
    const data = {
      body: body(raw).trim(),
      original: typeof raw === 'object' ? raw : undefined,
      author: identity(options, parts?.[2] ?? comment.author),
      created: date(parts?.[1] ?? comment.created, 'comment'),
    }
    if (!data.body) warnings.push('comment: missing or unsupported body')
    const hash = digest(options.botModel ? { ...data, author: data.author?.id } : data),
      count = (comments.get(hash) ?? 0) + 1
    comments.set(hash, count)
    add('comment', str(comment.id) || `${hash}:${count}`, data)
  }
  for (const kind of ['sprint', 'release'] as const) {
    for (const v of list(kind === 'sprint' ? fields.sprint : fields.versions)) {
      const f = object(v),
        raw = str(v),
        name = raw.match(/\bname=([^,\]]+)/)?.[1] ?? raw
      const state = (str(f.state) || raw.match(/state=(\w+)/)?.[1] || '').toLowerCase()
      const status =
        kind === 'release'
          ? f.released
            ? 'released'
            : 'planned'
          : state === 'closed'
            ? 'closed'
            : state === 'active'
              ? 'active'
              : 'planned'
      if (name) add(kind, str(f.id) || name, { name, status, source: v })
    }
  }
  const references: string[] = []
  for (const v of list(fields.attachment)) {
    const file = object(v),
      id = str(file.id),
      name = str(file.filename)
    if (!/^\d+$/.test(id) || !name) {
      references.push(str(v))
      warnings.push(`attachment ${name || id}: reference only, no file`)
      continue
    }
    files.push({
      id,
      name: name.replace(/[\\/\p{Cc}]/gu, '_'),
      mime: str(file.mimeType) || 'application/octet-stream',
      size: typeof file.size === 'number' ? file.size : null,
      author: identity(options, file.author),
      created: date(file.created, 'attachment'),
    })
  }
  if (references.length) extra.attachmentReferences = references
  let url = options.url ? `${options.url}/browse/${encodeURIComponent(key)}` : ''
  if (fields.url) {
    try {
      const u = new URL(str(fields.url))
      if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw new Error()
      url = u.origin + u.pathname
    } catch {
      warnings.push('url: invalid')
    }
  }
  if (!url) warnings.push('url: missing')
  return {
    id: str(fields.id),
    key,
    title,
    description: body(fields.description).trim(),
    url,
    type: get(config.types, type) ?? type,
    status: status || fallback,
    priority: mappedPriority ?? 'Medium',
    labels: words(fields.labels),
    parent: str(fields.parent),
    blockedBy,
    blocks,
    created: date(fields.created, 'created'),
    updated: date(fields.updated, 'updated'),
    reporter: identity(options, fields.reporter, fields.reporterid),
    assignee: identity(options, fields.assignee, fields.assigneeid),
    extra,
    records,
    files,
    warnings,
  }
}

export async function* csvTickets(csv: string, options: Options) {
  const parser = parse({ bom: true, skip_empty_lines: true, trim: true, max_record_size: 2_000_000 })
  const headers: string[] = []
  function* chunks() {
    const bytes = Buffer.from(csv)
    for (let i = 0; i < bytes.length; i += 65536) yield bytes.subarray(i, i + 65536)
  }
  Readable.from(chunks()).pipe(parser)
  try {
    for await (const row of parser) {
      if (!headers.length) {
        for (const h of row) headers.push(column(h, options.mapping))
        continue
      }
      const f: Fields = Object.create(null)
      for (const [i, h] of headers.entries()) {
        if (!row[i]) continue
        f[h] = f[h] ? [...list(f[h]), row[i]] : row[i]
        if (/^(inward|outward) issue link/i.test(h)) f.links = [...list(f.links), { relation: h, key: row[i] }]
      }
      yield ticket(f, options)
    }
  } catch {
    throw new ImportError('Malformed CSV. Check quoting and column counts.')
  }
}

export function apiTicket(item: Fields, names: Fields, options: Options) {
  const f = object(item.fields)
  const data: Fields = { key: item.key, id: item.id, comment: object(f.comment).comments }
  for (const [field, v] of Object.entries(f)) {
    if (field === 'comment' || field === 'worklog') continue
    if (field === 'issuelinks') {
      data.links = v
      continue
    }
    if (
      !known.has(column(field, options.mapping)) &&
      !field.startsWith('customfield_') &&
      !get(options.mapping.fields, field)
    )
      continue
    const name = str(names[field])
    const mapped =
      get(options.mapping.fields, field) ??
      get(options.mapping.fields, name) ??
      (['Sprint', 'Epic Link'].includes(name) ? name : field)
    data[column(mapped, options.mapping)] = v
  }
  const result = ticket(data, options)
  for (const k of ['summary', 'description', 'attachment', 'comment', 'worklog', 'status', 'assignee', 'reporter'])
    if (!(k in f)) result.warnings.push(`${k}: not returned by Jira`)
  if (!item.changelog) result.warnings.push('changelog: not returned by Jira')
  for (const [kind, values] of [
    ['history', object(item.changelog).histories],
    ['worklog', object(f.worklog).worklogs],
  ] as const) {
    for (const record of list(values).map(object)) {
      const user = object(record.author),
        id = str(user.accountId ?? user.key ?? user.name)
      const author = options.botModel
        ? identity(options, record.author)
        : {
            id,
            name: str(user.displayName) || id,
            actorId: get(options.mapping.identities, id) ?? null,
          }
      const changes = list(record.items)
        .map(object)
        .filter((x) => x.field === 'status')
      if (kind === 'history' && !changes.length) continue
      const details =
        kind === 'history'
          ? { changes }
          : {
              seconds: record.timeSpentSeconds,
              timeSpent: record.timeSpent,
              started: record.started,
              body: body(record.comment),
              original: record.comment,
            }
      result.records.push({
        kind,
        id: str(record.id) || digest(record),
        data: { ...details, author, created: str(record.created) },
      })
    }
  }
  return result
}
