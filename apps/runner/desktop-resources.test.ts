import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { resourceStatus } from './desktop-resource-schema.ts'
import { createResources, decision, resourceMonitor } from './desktop-resources.ts'

vi.mock('node:child_process', () => ({
  execFileSync: (file: string) => (file.endsWith('pmset') ? "Now drawing from 'AC Power'" : '1'),
}))
const schedule = { zone: 'UTC', windows: [], excluded: [], strict: false, acOnly: false }
const normal = { memory: 1, battery: null, diskMiB: 5000, load: 50 }
const now = Date.parse('2026-12-28T01:00Z')
it('uses the previous weekday after midnight, respects exceptions and only stops under strict hours', () => {
  const s = { ...schedule, windows: ['7 22:00-02:00'] }
  const health = { reading: normal, level: 0 }
  expect(decision(s, now, now, health).background).toBe(true)
  expect(decision({ ...s, zone: 'Asia/Shanghai' }, 0, now, health).background).toBe(false)
  expect(decision({ ...s, excluded: ['2026-12-28'] }, 0, now, health)).toMatchObject({
    foreground: false,
    continue: true,
  })
  expect(decision({ ...s, strict: true }, 0, now + 3600000, health).continue).toBe(false)
})
it('expires focus without clearing power restrictions or interrupting runs', () => {
  const at = (battery: number, until = 0) =>
    decision(schedule, until, now, { reading: { ...normal, battery }, level: 0 })
  expect(at(30, now + 1)).toMatchObject({ foreground: true, background: false, continue: true })
  expect(at(30, now).background).toBe(true)
  expect(at(29, now).reasons).toEqual(['heavy'])
  expect(at(19).reasons).toEqual(['low'])
  expect(at(9)).toMatchObject({ foreground: false, background: false, continue: true })
  expect(
    decision({ ...schedule, acOnly: true }, 0, now, { reading: { ...normal, battery: 80 }, level: 0 }).background,
  ).toBe(false)
})
it('admits single-slot background work on memory warning without overriding other limits', () => {
  const warning = { memory: 2, battery: null, diskMiB: 24193, load: 95 }
  const check = (patch: Partial<typeof normal> | { battery: number } = {}, until = 0) =>
    decision(schedule, until, now, resourceMonitor(() => ({ ...warning, ...patch }))(now))
  expect(check()).toMatchObject({ foreground: true, background: true, continue: true })
  expect(check({ load: 100 }).background).toBe(false)
  expect(check({ diskMiB: 2047 }).background).toBe(false)
  expect(check({ memory: 4 })).toMatchObject({ foreground: false, background: false, continue: true })
  expect(check({ battery: 19 }).background).toBe(false)
  expect(check({}, now + 1).background).toBe(false)
})
it('throttles load, blocks critical readings and recovers in stages', () => {
  let sample = { ...normal, load: 110 }
  const monitor = resourceMonitor(() => sample)
  const at = (ms: number) => decision(schedule, 0, now + ms, monitor(now + ms))
  expect(at(0)).toMatchObject({ foreground: true, background: false })
  sample = { ...normal, memory: 4 }
  expect(at(5000).foreground).toBe(false)
  sample = { ...normal, diskMiB: 100 }
  expect(at(10000).foreground).toBe(false)
  sample = normal
  expect(at(15000).foreground).toBe(false)
  expect(at(40000)).toMatchObject({ foreground: true, background: false })
  expect(at(70000).background).toBe(true)
})
it('rejects unknown data, persists limits without exposing identifiers and fails closed on corruption', async ({
  onTestFinished,
}) => {
  const root = mkdtempSync('/tmp/koi-resource-')
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const api = createResources(root),
    account = randomUUID()
  for (const c of [
    { action: 'status', extra: 'synthetic-secret' },
    { action: 'limit', account, limit: -1 },
    { action: 'focus', minutes: 1.2 },
    { action: 'schedule', schedule: { ...schedule, windows: ['1 25:00-03:00'] } },
  ])
    await expect(api.handle(c)).rejects.toThrow(/^RESOURCE_INPUT$/)
  const result = resourceStatus.parse(await api.handle({ action: 'limit', account, limit: 20 }))
  expect(JSON.stringify(result)).not.toContain(account)
  expect(readFileSync(`${root}/resources.json`, 'utf8')).not.toContain(account)
  await api.handle({ action: 'focus', minutes: 15 })
  const restarted = createResources(root)
  expect(restarted.backgroundLimit(account)).toBe(20)
  expect(restarted.backgroundLimit(randomUUID())).toBe(0)
  expect(restarted.check(true, 'start')).toBe(false)
  expect(restarted.check(true, 'continue')).toBe(true)
  writeFileSync(`${root}/resources.json`, 'synthetic-secret')
  const broken = createResources(root)
  expect(broken.check(false, 'start')).toBe(false)
  await expect(broken.handle({ action: 'status' })).rejects.toThrow(/^RESOURCE_STORAGE$/)
})

it('separates notification mute from work and persists overnight quiet hours', async ({ onTestFinished }) => {
  const root = mkdtempSync('/tmp/koi-mute-')
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const api = createResources(root)
  const muted = await api.handle({ action: 'mute', minutes: 15 })
  expect(muted.muted).toBe(true)
  expect(muted.until).toBe(0)
  expect(api.muted(muted.muteUntil)).toBe(false)
  await api.handle({ action: 'mute', minutes: 0 })
  await api.handle({ action: 'quiet', hours: { from: '22:00', to: '07:30' } })
  const restored = createResources(root)
  for (const [h, m, expected] of [
    [21, 59, false],
    [22, 0, true],
    [7, 29, true],
    [7, 30, false],
  ] as const)
    expect(restored.muted(new Date(2026, 11, 26, h, m).getTime())).toBe(expected)
  await expect(restored.handle({ action: 'quiet', hours: { from: '12:00', to: '12:00' } })).rejects.toThrow(
    'RESOURCE_INPUT',
  )
})
