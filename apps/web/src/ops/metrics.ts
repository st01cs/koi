import type { Issue, Page, RecordItem } from '../../../../packages/contracts/index.ts'

export async function collect<T extends { id: string }>(load: (offset: number) => Promise<Page<T>>) {
  const items = new Map<string, T>()
  let offset = 0
  for (;;) {
    const page = await load(offset)
    const before = items.size
    for (const item of page.items) items.set(item.id, item)
    offset += page.items.length
    if (offset >= page.total) return [...items.values()]
    if (before === items.size) throw new Error('INCOMPLETE_PAGE')
  }
}
export function summarize(
  issues: Pick<Issue, 'id' | 'status' | 'priority' | 'ready'>[],
  worklogs: Pick<RecordItem, 'issueId' | 'data'>[],
) {
  const ids = new Set(issues.map((i) => i.id))
  const minutes = worklogs.reduce((sum, r) => {
    const value = Number(r.data.minutes)
    return r.issueId && ids.has(r.issueId) && Number.isFinite(value) && value > 0 ? sum + value : sum
  }, 0)
  const counts = (key: 'status' | 'priority') => {
    const groups = new Map<string, number>()
    for (const item of issues) groups.set(item[key], (groups.get(item[key]) ?? 0) + 1)
    return [...groups]
  }
  return {
    total: issues.length,
    done: issues.filter((i) => i.status === 'Done').length,
    ready: issues.filter((i) => i.ready).length,
    minutes,
    status: counts('status'),
    priority: counts('priority'),
  }
}
