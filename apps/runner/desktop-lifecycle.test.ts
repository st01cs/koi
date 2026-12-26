import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createLifecycle } from './desktop-lifecycle.ts'

it('resumes onboarding, blocks after five crashes, repairs without enabling work, and protects unrelated login items', ({
  onTestFinished,
}) => {
  const home = mkdtempSync('/tmp/koi-home-')
  onTestFinished(() => rmSync(home, { recursive: true }))
  const root = join(home, '.koi-development')
  mkdirSync(root)
  const binary = join(home, 'Applications/Runner.app/Contents/MacOS/runner')
  const start = () => createLifecycle(root, home, binary)
  const first = start()
  expect(first.accepting()).toBe(false)
  first.handle({ action: 'step', step: 3 })
  first.close()
  const next = start()
  expect(next.handle({ action: 'status' }).step).toBe(3)
  next.handle({ action: 'configure', mode: 'background', login: true })
  expect(next.accepting()).toBe(true)
  for (let i = 0; i < 4; i++) expect(start().blocked()).toBe(false)
  const blocked = start()
  expect(blocked.blocked()).toBe(true)
  expect(blocked.accepting()).toBe(false)
  blocked.handle({ action: 'repair' })
  expect(blocked.accepting()).toBe(false)
  const path = join(home, 'Library/LaunchAgents/io.koi.runner.development.login.plist')
  writeFileSync(path, 'other')
  expect(() => blocked.handle({ action: 'configure', mode: 'check', login: false })).toThrow('FOREIGN_ENTRY')
  expect(readFileSync(path, 'utf8')).toBe('other')
})
