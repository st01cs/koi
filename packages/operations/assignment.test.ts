import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { policy } from './activity.ts'
import { catalog } from './index.ts'

it('AC-BOT-13 assignment automation requires an explicit operator choice', () => {
  const base = { projectId: randomUUID(), level: 2 }
  expect(policy.parse(base).assignmentMode).toBe('notify')
  expect(policy.parse({ ...base, assignmentMode: 'execute' }).includePending).toBe(false)
  expect(policy.safeParse({ ...base, assignmentMode: 'all' }).success).toBe(false)
  expect(policy.safeParse({ ...base, assignmentMode: 'execute', level: 1 }).success).toBe(false)
  expect(policy.safeParse({ ...base, assignmentMode: 'accept', level: 0 }).success).toBe(false)
  expect(policy.safeParse({ ...base, assignmentMode: 'notify', includePending: true }).success).toBe(false)
  expect(catalog('v2', 'extended').some((op) => op.name === 'activity policy')).toBe(false)
  expect(catalog('v2', 'cli').some((op) => op.name === 'activity policy')).toBe(true)
})
