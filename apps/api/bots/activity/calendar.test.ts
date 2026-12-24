import { expect, test } from 'vitest'
import { schedule } from '../../../../packages/operations/activity.ts'
import { inside, next } from './calendar.ts'
const base = schedule.parse({
  projectId: crypto.randomUUID(),
  task: 'heartbeat',
  cadence: { type: 'interval', minutes: 5 },
  zone: 'Asia/Shanghai',
  window: { start: 22, end: 6 },
  dailyLimit: 1,
})
const now = Date.parse('2026-12-23T14:01:00Z')
test('missed intervals advance once without drift; windows cross local midnight', () => {
  expect(next(base, now, now - 61 * 60000)?.toISOString()).toBe('2026-12-23T14:05:00.000Z')
  expect(next(base, now + 8 * 3600000)?.toISOString()).toBe('2026-12-24T14:00:00.000Z')
  expect(inside(base, now)).toBe(true)
  expect(inside(base, now + 8 * 3600000)).toBe(false)
  expect(next({ ...base, cadence: { type: 'once', at: new Date(now).toISOString() } }, now)).toBeNull()
})
test('weekly and bounded cron respect timezone and skip missing wall times', () => {
  expect(next({ ...base, cadence: { type: 'weekly', weekday: 0, hour: 3, minute: 0 } }, now)?.toISOString()).toBe(
    '2026-12-26T19:00:00.000Z',
  )
  expect(next({ ...base, cadence: { type: 'cron', expression: '*/10 * * * *' } }, now)?.toISOString()).toBe(
    '2026-12-23T14:10:00.000Z',
  )
  expect(
    next(
      { ...base, window: undefined, zone: 'America/New_York', cadence: { type: 'daily', hour: 2, minute: 30 } },
      Date.parse('2026-03-08T05:00:00Z'),
    )?.toISOString(),
  ).toBe('2026-03-09T06:30:00.000Z')
  expect(() => next({ ...base, zone: 'Bad/Zone' }, now)).toThrow('INVALID_TIME_ZONE')
  expect(schedule.safeParse({ ...base, cadence: { type: 'cron', expression: '*/0 * * * *' } }).success).toBe(false)
})
