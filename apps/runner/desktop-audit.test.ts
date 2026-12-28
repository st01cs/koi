import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { audit } from './desktop-audit.ts'

it('AC-DESK-38 rotates oldest routine successes in batches without aging out protected events', async () => {
  const root = mkdtempSync('/tmp/koi-audit-')
  vi.useFakeTimers({ now: Date.parse('2026-01-01T00:00:00Z') })
  const log = audit(root)
  const db = new DatabaseSync(join(root, 'audit.sqlite'))
  try {
    const run = log.wrap(async () => ({ pid: 1, paused: false }))
    const seed = db.prepare('INSERT INTO events VALUES(?,?,?,?,?)')
    const old = '2025-01-01T00:00:00.000Z'
    for (let i = 0; i < 257; i++) seed.run(randomUUID(), old, 'tools', 'gui', 'ok')
    seed.run(randomUUID(), old, 'tools', 'gui', 'failed')
    seed.run(randomUUID(), old, 'emergency-stop', 'gui', 'ok')
    seed.run(randomUUID(), old, 'handoff', 'cli', 'ok')
    const rows = () =>
      db
        .prepare('SELECT action FROM events ORDER BY rowid')
        .all()
        .map((row) => row.action)
    vi.setSystemTime(new Date('2026-06-30T00:00:00Z'))
    await run('pause', {}, 'gui')
    expect(rows()).toEqual(['started', 'tools', 'tools', 'emergency-stop', 'handoff', 'pause'])
    await run('resume', {}, 'gui')
    expect(rows()).toEqual(['started', 'tools', 'emergency-stop', 'handoff', 'pause', 'resume'])
    vi.setSystemTime(new Date('2026-07-01T00:00:00Z'))
    await run('pause', {}, 'gui')
    expect(rows()).toEqual(['tools', 'emergency-stop', 'handoff', 'pause', 'resume', 'pause'])
  } finally {
    vi.useRealTimers()
    db.close()
    log.close()
    rmSync(root, { recursive: true })
  }
})

it('records a rejected CA preflight without its certificate or target', async () => {
  const root = mkdtempSync('/tmp/koi-audit-')
  const log = audit(root)
  try {
    const run = log.wrap(async () => ({ pid: 1, paused: false, data: { problem: 'untrusted' } }))
    await run('pair', { action: 'saveCA', pem: 'synthetic', baseUrl: 'https://synthetic.invalid' }, 'gui')
    const { events } = await run('logs', {}, 'gui')
    expect(events?.at(-1)).toMatchObject({ action: 'pair', outcome: 'failed' })
    expect(JSON.stringify(events)).not.toContain('synthetic')
  } finally {
    log.close()
    rmSync(root, { recursive: true })
  }
})
