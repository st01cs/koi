import type { Issue } from '../../../packages/contracts/index.ts'
import { z } from 'zod'

export const pages = [
  'board',
  'list',
  'tree',
  'sprint',
  'docs',
  'mine',
  'agents',
  'inbox',
  'automation',
  'settings',
  'runs',
  'reports',
  'import',
] as const
export type View = (typeof pages)[number]
export const filters = z.object({
  q: z.string().catch(''),
  status: z.string().catch(''),
  priority: z.string().catch(''),
  label: z.string().catch(''),
  type: z.string().catch(''),
  assignee: z.string().catch(''),
  sort: z.enum(['rank', 'priority', 'recent']).catch('rank'),
  column: z.enum(['none', 'component', 'dueDate', 'labels']).catch('none'),
  group: z.enum(['none', 'status', 'priority', 'type']).catch('none'),
})
export const route = z.object({
  space: z.string().catch(''),
  project: z.string().catch(''),
  issue: z.string().catch(''),
  view: z.enum(pages).catch('board'),
  doc: z.string().catch(''),
  ...filters.shape,
})
export type LocationState = z.infer<typeof route>
export const priorities = ['Urgent', 'High', 'Medium', 'Low', 'None']
export const issueTypes = ['Task', 'Story', 'Bug', 'Epic', 'Improvement', 'Research']
export const defaults = route.parse({})
export const clearFilters = filters.parse({})
export function issueQuery(f: z.infer<typeof filters>, mine?: string) {
  const params = new URLSearchParams()
  for (const key of ['q', 'priority', 'status', 'type', 'label'] as const) if (f[key]) params.set(key, f[key])
  const assignee = mine || f.assignee
  if (assignee) params.set('assigneeId', assignee === 'none' ? 'null' : assignee)
  if (f.sort === 'recent') {
    params.set('sort', 'updatedAt')
    params.set('order', 'desc')
  }
  if (f.sort === 'priority') params.set('sort', 'priority')
  return params.toString()
}
export function treeRows(items: Issue[], collapsed: Set<string>) {
  const rows: { issue: Issue; depth: number; hasChildren: boolean }[] = []
  const children = new Map<string | null, Issue[]>()
  const visible = new Set(items.map((i) => i.id))
  for (const item of items) {
    const parent = item.parentId && visible.has(item.parentId) ? item.parentId : null
    const group = children.get(parent) ?? []
    group.push(item)
    children.set(parent, group)
  }
  function visit(parent: string | null, depth: number) {
    for (const issue of children.get(parent) ?? []) {
      rows.push({ issue, depth, hasChildren: children.has(issue.id) })
      if (!collapsed.has(issue.id)) visit(issue.id, depth + 1)
    }
  }
  visit(null, 0)
  return rows
}
