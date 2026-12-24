import { expect, test } from 'vitest'
import { advance } from './wakes.ts'
const base = { pair: null, depth: 0, idle: 0, rounds: 0, progress: 'ready', derived: 0 }
test('chain ceilings count Bot pairs in either direction and only server-observed progress resets idle', () => {
  expect(advance({ ...base, depth: 9 }, 'b', 'a', 'changed').reason).toBe('depth')
  expect(advance({ ...base, pair: ['a', 'b'], rounds: 5 }, 'b', 'a', 'changed').reason).toBe('pair')
  expect(advance({ ...base, idle: 2 }, 'a', 'b', 'ready').reason).toBe('no-progress')
  expect(advance({ ...base, idle: 2 }, 'a', 'b', 'changed').reason).toBeNull()
  expect(advance({ ...base, derived: 20 }, 'b', 'a', 'changed').reason).toBe('derived')
})
