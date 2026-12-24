import type { Schedule } from '../../../../packages/operations/activity.ts'
import { fail } from '../../core.ts'

// Node 26 ships Temporal. The ES2024 TypeScript lib does not declare it yet.
type Local = {
  hour: number
  minute: number
  dayOfWeek: number
  epochMilliseconds: number
  add(delta: { minutes?: number; days?: number }): Local
  with(fields: { hour: number; minute: number; second: number; millisecond: number }): Local
  toPlainDate(): { toString(): string }
}
declare const Temporal: { Instant: { fromEpochMilliseconds(ms: number): { toZonedDateTimeISO(zone: string): Local } } }
function local(ms: number, zone: string) {
  try {
    return Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone)
  } catch {
    fail(422, 'INVALID_TIME_ZONE')
  }
}
export function day(ms: number, zone: string) {
  return local(ms, zone).toPlainDate().toString()
}
export function inside(spec: Schedule, ms: number) {
  const w = spec.window
  if (!w) return true
  const hour = local(ms, spec.zone).hour
  return w.start < w.end ? hour >= w.start && hour < w.end : hour >= w.start || hour < w.end
}
export function defer(spec: Schedule, ms: number) {
  if (!spec.window || inside(spec, ms)) return new Date(ms)
  const time = local(ms, spec.zone)
  const day = time.hour >= spec.window.start ? time.add({ days: 1 }) : time
  return new Date(day.with({ hour: spec.window.start, minute: 0, second: 0, millisecond: 0 }).epochMilliseconds)
}
export function next(spec: Schedule, after: number, due = after) {
  const time = occurrence(spec, after, due)
  return time ? defer(spec, time.getTime()) : null
}
function occurrence(spec: Schedule, after: number, due = after): Date | null {
  const start = local(after, spec.zone),
    rule = spec.cadence
  if (rule.type === 'once') return Date.parse(rule.at) > after ? new Date(rule.at) : null
  if (rule.type === 'interval') {
    const period = rule.minutes * 60000
    return new Date(due + (Math.floor((after - due) / period) + 1) * period)
  }
  const [minute, hour, , , weekday] =
    rule.type === 'cron'
      ? rule.expression.split(' ')
      : [String(rule.minute), String(rule.hour), '', '', rule.type === 'weekly' ? String(rule.weekday) : '*']
  // At most one week plus a second occurrence for a missing DST hour.
  for (let d = 0; d <= 14; d++) {
    const date = start.add({ days: d })
    if (weekday !== '*' && date.dayOfWeek % 7 !== Number(weekday)) continue
    for (let h = hour === '*' ? (d === 0 ? start.hour : 0) : Number(hour); h < 24; h++) {
      const step = minute === '*' ? 1 : minute!.startsWith('*/') ? Number(minute!.slice(2)) : 0
      const first = step
        ? d === 0 && h === start.hour
          ? Math.ceil((start.minute + 1) / step) * step
          : 0
        : Number(minute)
      for (let m = first; m < 60; m += step || 60) {
        const candidate = date.with({ hour: h, minute: m, second: 0, millisecond: 0 })
        if (candidate.hour === h && candidate.minute === m && candidate.epochMilliseconds > after)
          return new Date(candidate.epochMilliseconds)
      }
      if (hour !== '*') break
    }
  }
  fail(422, 'NO_NEXT_OCCURRENCE')
}
