import { expect, it } from 'vitest'
import { collect, summarize } from './metrics.ts'

it('reports each visible issue once across overlapping pages', async () => {
  const ids = ['a', 'b', 'b', 'c']
  const rows = await collect(async (offset) => ({
    items: ids.slice(offset, offset + 2).map((id) => ({ id })),
    total: 4,
  }))
  expect(rows).toEqual([{ id: 'a' }, { id: 'b' }, { id: 'c' }])
})
it('does not present a partial page as complete', async () => {
  await expect(collect(async () => ({ items: [], total: 3 }))).rejects.toThrow('INCOMPLETE_PAGE')
})
it('keeps logged effort and completed work scoped to the selected issues', () => {
  expect(
    summarize(
      [
        { id: 'a', status: 'Done', priority: 'High', ready: false },
        { id: 'b', status: 'Canceled', priority: 'High', ready: false },
      ],
      [
        { issueId: 'a', data: { minutes: 15 } },
        { issueId: 'b', data: { minutes: 45 } },
        { issueId: 'other', data: { minutes: 90 } },
        { issueId: 'a', data: { minutes: 'unknown' } },
      ],
    ),
  ).toEqual({
    total: 2,
    done: 1,
    ready: 0,
    minutes: 60,
    status: [
      ['Done', 1],
      ['Canceled', 1],
    ],
    priority: [['High', 2]],
  })
})
