import { expect, it } from 'vitest'
import { clearFilters, route, workspaceView, issueQuery, treeRows } from './model.ts'
const base = {
  key: 'ABC-1',
  title: '整理流程',
  status: 'To Do',
  description: '',
  labels: ['客户端'],
  fields: { component: 'React' },
  criteria: [],
  parentId: null,
  rank: 0,
  type: 'Task',
  assigneeId: null,
  assignment: 'unassigned' as const,
  version: 1,
  revision: 1,
  updatedAt: '',
  createdAt: '',
  projectId: 'test',
  ready: false,
  sprintId: null,
  blockedBy: [],
}
const parent = { ...base, id: 'a', priority: 'Low' }
const child = {
  ...base,
  id: 'b',
  key: 'ABC-2',
  title: '处理导入',
  parentId: 'a',
  priority: 'High',
  assigneeId: 'u',
}
it('passes literal text and structured filters without letting a query change the project', () => {
  const q = new URLSearchParams(
    issueQuery({ ...clearFilters, q: 'REA 处理&projectId=2', sort: 'recent', assignee: 'none' }),
  )
  expect(Object.fromEntries(q)).toEqual({
    q: 'REA 处理&projectId=2',
    sort: 'updatedAt',
    order: 'desc',
    assigneeId: 'null',
  })
  expect(issueQuery({ ...clearFilters, assignee: 'other' }, 'me')).toBe('assigneeId=me')
})
it('keeps filtered children reachable and supports collapsing a branch', () => {
  expect(treeRows([child, parent], new Set()).map((r) => [r.issue.id, r.depth])).toEqual([
    ['a', 0],
    ['b', 1],
  ])
  expect(treeRows([child], new Set())[0]?.depth).toBe(0)
  expect(treeRows([parent, child], new Set(['a']))).toHaveLength(1)
})
it('falls back to a safe board for malformed links', () => {
  expect(route.parse({ view: 'secret', sort: 42, issue: 'ABC-1' })).toMatchObject({
    view: 'board',
    sort: 'rank',
    issue: 'ABC-1',
  })
})

it('keeps Bot profiles linkable without exposing legacy pages in a switched workspace', () => {
  const bot = '7d82726a-3373-4fef-83d5-be79fb099721'
  expect(route.parse({ view: 'bots', bot, botTab: 'files' })).toMatchObject({ view: 'bots', bot, botTab: 'files' })
  expect(route.parse({ view: 'bots', bot: '../members' }).bot).toBe('')
  expect(workspaceView('bots', false)).toBe('board')
  expect(workspaceView('agents', false)).toBe('agents')
  expect(workspaceView('runs', false)).toBe('runs')
  expect(workspaceView('bots', true)).toBe('bots')
  expect(workspaceView('agents', true)).toBe('bots')
  expect(workspaceView('runs', true)).toBe('bots')
  expect(workspaceView('automation', true)).toBe('automation')
})

it('lands in personal work only for an unscoped v2 visit and preserves project and message links', () => {
  expect(workspaceView('board', true, true)).toBe('mine')
  expect(workspaceView('board', false, true)).toBe('board')
  expect(workspaceView('board', true, false)).toBe('board')
  expect(workspaceView('messages', false)).toBe('board')
  expect(workspaceView(route.parse({ view: 'messages' }).view, true)).toBe('messages')
})
