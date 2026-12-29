import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, openSync, readFileSync, renameSync, statfsSync, writeFileSync } from 'node:fs'
import { availableParallelism, freemem, loadavg, totalmem } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'

import { quietHours, schedule } from './desktop-resource-schema.ts'

const quota = z.int().min(0).max(10000)
const policy = z.strictObject({
  schedule,
  until: z.int().min(0).max(8640000000000000),
  quiet: quietHours.default(null),
  muteUntil: z.int().min(0).max(8640000000000000).default(0),
  limits: z.record(z.hash('sha256'), quota),
})
const duration = z.union([z.int().min(0).max(1440), z.literal('today')])
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('status') }),
  z.strictObject({ action: z.literal('mute'), minutes: duration }),
  z.strictObject({ action: z.literal('quiet'), hours: quietHours }),
  z.strictObject({ action: z.literal('focus'), minutes: duration }),
  z.strictObject({ action: z.literal('schedule'), schedule }),
  z.strictObject({ action: z.literal('limit'), account: z.uuid(), limit: quota }),
])
type Schedule = z.infer<typeof schedule>
const key = (account: string) => createHash('sha256').update(account).digest('hex')

function within(s: Schedule, now: number) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: s.zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const { year, month, day, hour, minute } = Object.fromEntries(parts.map((p) => [p.type, p.value]))
  const date = `${year}-${month}-${day}`
  if (s.excluded.includes(date)) return false
  if (!s.windows.length) return true
  const weekday = new Date(date).getUTCDay() || 7
  const time = `${hour}:${minute}`
  return s.windows.some((line) => {
    const [days = '', start = '', end = ''] = line.split(/[ -]/)
    const today = days.includes(String(weekday))
    if (start < end) return today && time >= start && time < end
    return (today && time >= start) || (days.includes(String(weekday === 1 ? 7 : weekday - 1)) && time < end)
  })
}

type Reading = { battery: number | null; diskMiB: number; memory: number; load: number }
function read(root: string): Reading {
  const { bavail, bsize } = statfsSync(root)
  let battery = null
  let memory = freemem() / totalmem() < 0.03 ? 4 : freemem() / totalmem() < 0.1 ? 2 : 1
  if (process.platform === 'darwin') {
    const run = (file: string, args: string[]) =>
      execFileSync(file, args, {
        timeout: 750,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { LC_ALL: 'C' },
      }).trim()
    const power = run('/usr/bin/pmset', ['-g', 'batt'])
    if (!power.includes("'AC Power'")) {
      const match = power.match(/'Battery Power'[\s\S]*?\s(\d{1,3})%/)
      if (!match || Number(match[1]) > 100) throw Error('POWER')
      battery = Number(match[1])
    }
    memory = Number(run('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level']))
    if (![1, 2, 4].includes(memory)) throw Error('MEMORY')
  }
  return {
    battery,
    memory,
    diskMiB: Math.floor((bavail * bsize) / 1048576),
    load: Math.round(((loadavg()[0] ?? 0) * 100) / availableParallelism()),
  }
}

export function resourceMonitor(sample: () => Reading) {
  let next = 0,
    reading: Reading | null = null,
    level = 0,
    recoverAt = 0
  return (now: number) => {
    if (now >= next || now < next - 5000) {
      next = now + 5000
      try {
        reading = sample()
      } catch {
        reading = null
      }
      // A memory warning caps concurrency at one, already enforced by the desktop single slot.
      const target =
        !reading || reading.memory === 4 || reading.diskMiB < 512
          ? 2
          : reading.diskMiB < 2048 || reading.load >= 100
            ? 1
            : 0
      if (target >= level || now < recoverAt - 30000) {
        level = target
        recoverAt = now + 30000
      } else if (now >= recoverAt) {
        level--
        recoverAt = now + 30000
      }
    }
    return { reading, level }
  }
}

export function decision(
  s: Schedule,
  until: number,
  now: number,
  { reading, level }: ReturnType<ReturnType<typeof resourceMonitor>>,
) {
  const open = within(s, now)
  const battery = reading?.battery ?? null
  const reasons = []
  if (!open) reasons.push('schedule')
  if (!reading) reasons.push('monitor')
  if (level) reasons.push(level === 2 ? 'critical' : 'pressure')
  if (until > now) reasons.push('focus')
  if (battery !== null) {
    if (s.acOnly) reasons.push('acOnly')
    if (battery < 30) reasons.push(battery < 10 ? 'save' : battery < 20 ? 'low' : 'heavy')
  }
  return {
    reasons,
    background: !reasons.length,
    foreground: open && level < 2 && (battery === null || battery >= 10),
    continue: open || !s.strict,
  }
}

export function createResources(root: string) {
  const file = join(root, 'resources.json')
  const monitor = resourceMonitor(() => read(root))
  let state: z.infer<typeof policy> = {
    schedule: { zone: 'UTC', windows: [], excluded: [], strict: false, acOnly: false },
    quiet: null,
    muteUntil: 0,
    limits: {},
    until: 0,
  }
  let broken = false
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      state = policy.parse(JSON.parse(readFileSync(fd, 'utf8')))
    } finally {
      closeSync(fd)
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') broken = true
  }
  return {
    muted(now = Date.now()) {
      if (state.muteUntil > now) return true
      if (!state.quiet) return false
      const { from, to } = state.quiet
      const d = new Date(now)
      const local = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
      return from < to ? local >= from && local < to : local >= from || local < to
    },
    backgroundLimit(account: string) {
      if (broken) return null
      return z.uuid().safeParse(account).success ? (state.limits[key(account)] ?? 0) : 0
    },
    check(background: boolean, phase: 'start' | 'continue') {
      if (broken) return false
      const now = Date.now()
      const d = decision(state.schedule, state.until, now, monitor(now))
      return phase === 'continue' ? d.continue : background ? d.background : d.foreground
    },
    async handle(input: unknown, setLimit?: (account: string, limit: number) => void) {
      if (broken) throw Error('RESOURCE_STORAGE')
      const parsed = command.safeParse(input)
      if (!parsed.success) throw Error('RESOURCE_INPUT')
      const c = parsed.data,
        now = Date.now()
      if (c.action === 'limit' && setLimit) setLimit(c.account, c.limit)
      else if (c.action !== 'status') {
        const next = { ...state }
        if (c.action === 'schedule') next.schedule = c.schedule
        if (c.action === 'quiet') next.quiet = c.hours
        if (c.action === 'focus' || c.action === 'mute')
          next[c.action === 'focus' ? 'until' : 'muteUntil'] =
            c.minutes === 'today' ? new Date(now).setHours(24, 0, 0, 0) : c.minutes ? now + c.minutes * 60000 : 0
        if (c.action === 'limit') {
          next.limits = { ...state.limits }
          if (c.limit) next.limits[key(c.account)] = c.limit
          else delete next.limits[key(c.account)]
        }
        try {
          const tmp = join(root, `.resources-${randomUUID()}`)
          writeFileSync(tmp, JSON.stringify(next), { flag: 'wx', mode: 0o600, flush: true })
          renameSync(tmp, file)
          state = next
        } catch {
          throw Error('RESOURCE_STORAGE')
        }
      }
      const { schedule, until } = state
      const health = monitor(now)
      return {
        schedule: structuredClone(schedule),
        quiet: structuredClone(state.quiet),
        muteUntil: state.muteUntil,
        muted: this.muted(now),
        until,
        ...structuredClone(health),
        ...decision(schedule, until, now, health),
        rssMiB: Math.round(process.memoryUsage().rss / 1048576),
      }
    },
  }
}
