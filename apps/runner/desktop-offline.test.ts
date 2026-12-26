import { randomUUID } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { audit } from './desktop-audit.ts'
import { offlineDoctor } from './desktop-offline.ts'
import { openStore } from './desktop-store.ts'

it('offline counts do not claim, migrate, disclose, or follow redirected stores', ({ onTestFinished }) => {
  const root = mkdtempSync('/tmp/koi-offline-')
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  expect(offlineDoctor(root)).toMatchObject({ live: 'unknown', index: null, audit: null })
  expect(readdirSync(root)).toEqual([])
  const db = openStore(root),
    id = randomUUID()
  db.beginRun(id)
  db.close()
  audit(root).close()
  const file = join(root, 'desktop.sqlite'),
    before = readFileSync(file)
  const result = offlineDoctor(root)
  expect(result).toMatchObject({
    index: { connections: 0, runs: 1, unverified: 1, deliveries: 0 },
    audit: { events: 1, failures: 0 },
  })
  expect(JSON.stringify(result)).not.toContain(id)
  expect(readFileSync(file).equals(before)).toBe(true)
  renameSync(file, file + '.bak')
  symlinkSync(file + '.bak', file)
  expect(offlineDoctor(root)).toMatchObject({ index: null, audit: { events: 1 } })
})
