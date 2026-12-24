import { randomBytes } from 'node:crypto'
import { expect, test } from 'vitest'
import { homeAccess, homePush, unsafeHomeText } from '../../../../packages/operations/home.ts'

test('Home allows exact Markdown file names only within the granted directory', () => {
  expect(homeAccess('SOUL.md', false)).toBe('approval')
  expect(homeAccess('Memory.md', false)).toBe('index')
  expect(homeAccess('knowledge/shared/手册/Read Me.md', false)).toBe('edit')
  expect(homeAccess('knowledge/private/log.md', true)).toBe('edit')
  expect(homeAccess('knowledge/private/log.md', false)).toBe('denied')
  for (const path of [
    'soul.md',
    'Memory.MD',
    '.koi/config.md',
    '/AGENTS.md',
    'knowledge/shared/../private/x.md',
    'knowledge/shared//x.md',
    'knowledge/shared/%2e%2e/x.md',
    'knowledge/shared/.env',
    'knowledge/shared/a.md/b.md',
    'knowledge/shared/a\\b.md',
    'knowledge/shared/a.md\0',
  ])
    expect(homeAccess(path, true)).toBe('denied')
})

test('Home rejects malformed text and recognizable credentials, not references', () => {
  for (const text of [
    '\0',
    '\ud800',
    'API_KEY=' + crypto.randomUUID(),
    randomBytes(32).toString('base64url'),
    `Bearer ${crypto.randomUUID()}`,
    '-----BEGIN PRIVATE KEY-----',
    `https://test:${crypto.randomUUID()}@example.test`,
  ])
    expect(unsafeHomeText(text)).toBe(true)
  expect(unsafeHomeText('Use credentialRef: docs-reader. Never store passwords.')).toBe(false)
})

test('CLI, MCP and REST require an explicit base and cannot set approval or authorship', () => {
  const path = 'knowledge/shared/Intro.md'
  const parse = (change: object) =>
    homePush.safeParse({ reason: 'Move file', changes: [{ path, content: null, ...change }] }).success
  expect(parse({ baseVersion: 1 })).toBe(true)
  expect(parse({})).toBe(false)
  expect(parse({ baseVersion: -1 })).toBe(false)
  expect(parse({ baseVersion: 1, actorId: crypto.randomUUID() })).toBe(false)
  expect(parse({ baseVersion: 1, approved: true })).toBe(false)
})
