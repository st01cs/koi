import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { request } from '../../packages/runner-client/index.ts'
import { navigation } from '../../packages/runner-contracts/index.ts'
import { desktopBuild } from './desktop-build.ts'
import { offlineDoctor } from './desktop-offline.ts'
import { privatePath } from './shared.ts'

const pages = [
  'overview',
  'pending',
  'running',
  'history',
  'tools',
  'workspace',
  'storage',
  'spaces',
  'agents',
  'permissions',
  'resources',
  'logs',
  'settings',
]
const legacy: Record<string, string> = {
  approve: 'permissions',
  deny: 'permissions',
  repository: 'workspace',
  cleanup: 'storage',
  export: 'history',
  uninstall: 'settings',
  agents: 'agents',
  scan: 'tools',
}
const flag = { type: 'boolean' } as const
const text = { type: 'string' } as const
const fail = (code: number, message: string) => {
  process.exitCode = code
  console.error(message)
}
export async function desktopCli(root: string, action: string, args = process.argv.slice(3)) {
  const parsed = (() => {
    try {
      return parseArgs({
        args,
        options: {
          json: flag,
          verbose: flag,
          offline: flag,
          connections: flag,
          'non-interactive': flag,
          connection: text,
          page: text,
          server: text,
          run: text,
          lang: text,
          now: flag,
          help: flag,
        },
      }).values
    } catch {
      return null
    }
  })()
  if (!parsed || (parsed.lang && !['en', 'zh'].includes(parsed.lang))) return fail(2, 'Invalid options. See help.')
  const zh = parsed.lang === 'zh' || (!parsed.lang && process.env.LANG?.startsWith('zh'))
  const t = (a: string, b: string) => (zh ? a : b)
  const noninteractive = parsed['non-interactive'] || !process.stdin.isTTY
  const confirm = async (prompt: string) => {
    if (noninteractive) return false
    const reader = createInterface({ input: process.stdin, output: process.stderr })
    try {
      return (await reader.question(prompt + ' [yes] ')) === 'yes'
    } finally {
      reader.close()
    }
  }

  const path = join(root, 'control.sock')
  const service = process.argv[1]!
  const label = 'io.koi.runner.development.' + createHash('sha256').update(root).digest('hex').slice(0, 20)
  const domain = `gui/${process.getuid?.()}`
  const job = `${domain}/${label}`
  const ctl = (...args: string[]) => spawnSync('/bin/launchctl', args, { stdio: 'ignore', timeout: 20000 }).status === 0
  const output = (data: object) =>
    console.log(
      parsed.json || !process.stdout.isTTY
        ? JSON.stringify({ schemaVersion: 1, ...data })
        : Object.entries(data)
            .filter(([, v]) => v !== undefined)
            .map(([k, v]) => `${k}  ${typeof v === 'object' ? JSON.stringify(v) : v}`)
            .join('\n'),
    )
  if (parsed.offline && action !== 'doctor') return fail(2, 'Invalid option for command')
  if (action === 'version')
    return output({ name: 'koi Runner', version: desktopBuild ?? '0.0.1', channel: 'development', protocol: 1 })
  if (
    (parsed.connection && !['disconnect', 'pause', 'resume'].includes(action)) ||
    (parsed.now && action !== 'stop') ||
    (parsed.page && action !== 'open') ||
    (parsed.server !== undefined && action !== 'connect') ||
    (parsed.run !== undefined && action !== 'open')
  )
    return fail(2, 'Invalid option for command')
  if (parsed.help) action = 'help'
  if (action === 'help')
    return console.log(
      [
        'koi Runner · Development',
        'version status start stop restart connect disconnect pause resume emergency-stop doctor logs open help',
        'doctor [--offline] [--json]',
        'status [--connections] [--verbose] [--json]',
        'open [--page ' + pages.join('|') + ']',
        'open --run UUID',
        'connect [--server URL]',
        'disconnect --connection ALIAS',
        'stop [--now]',
        '--non-interactive  --lang zh|en',
        t(
          '连接通过桌面向导完成。急停需在桌面验证解除。',
          'Connect opens the desktop wizard. Emergency recovery requires desktop verification.',
        ),
      ].join('\n'),
    )
  if (action === 'doctor' && parsed.offline) return output(offlineDoctor(root))
  const migrated = Object.hasOwn(legacy, action) ? legacy[action] : undefined
  if (action === 'open' || action === 'connect' || migrated) {
    const page =
      parsed.run !== undefined
        ? (parsed.page ?? 'history')
        : (migrated ?? (action === 'connect' ? 'spaces' : (parsed.page ?? 'overview')))
    const hint =
      parsed.run !== undefined
        ? { page, run: parsed.run }
        : parsed.server !== undefined
          ? { page, server: parsed.server }
          : undefined
    if (hint && !navigation.safeParse(hint).success) return fail(2, 'Invalid destination')
    if (!pages.includes(page)) return fail(2, 'Unknown page')
    if (migrated) console.error(t('此操作已迁至 GUI', 'Moved to GUI') + ` · ${page}`)
    if (parsed['non-interactive']) return fail(6, 'Desktop interaction required')
    if (process.platform !== 'darwin') return fail(9, 'macOS required')
    const app = join(dirname(service), '../..')
    if (!app.endsWith('.app')) return fail(3, 'Desktop unavailable')
    if (action === 'connect' && !(await request(path, 'status').catch(() => null))) {
      if (spawnSync(process.execPath, [service, 'start'], { stdio: 'ignore', timeout: 30000 }).status !== 0)
        return fail(3, 'Service unavailable')
    }
    if (hint) await request(path, 'navigate', hint)
    if (
      spawnSync('/usr/bin/open', ['-n', '--env', `KOI_PREVIEW_HOME=${root}`, '--env', `KOI_RUNNER_PAGE=${page}`, app])
        .status !== 0
    )
      return fail(3, 'Desktop unavailable')
    return
  }
  if (['start', 'stop', 'restart'].includes(action)) {
    if (process.platform !== 'darwin') throw Error()
    mkdirSync(root, { recursive: true, mode: 0o700 })
    await privatePath(root, true)
    const loaded = ctl('print', job)
    if (loaded && action !== 'start') {
      const current = await request(path, 'status').catch(() => null)
      if (!current) return fail(3, 'Service state unknown. Check diagnostics.')
      if (current.history?.some((r) => r.state === 'unknown'))
        return fail(7, 'Unknown execution state. Inspect history before stopping.')
      if (parsed.now) {
        if (!(await confirm(t('立即停止并保持急停？', 'Stop immediately and keep emergency lock?'))))
          return fail(6, 'Confirmation required')
        await request(path, 'emergency-stop')
      }
      let state = await request(path, 'drain', true)
      try {
        while (state.lifecycle?.active) {
          await delay(400)
          state = await request(path, 'status')
        }
      } catch {
        await request(path, 'drain', false).catch(() => {})
        return fail(3, 'Service state unknown')
      }
    }
    if (action === 'stop') {
      if (loaded && !ctl('bootout', job)) throw Error()
      for (let i = 0; i < 80; i++) {
        if (!ctl('print', job) && !(await request(path, 'status').catch(() => null)))
          return output({ service: 'unregistered' })
        await delay(100)
      }
      throw Error()
    }
    if (!loaded) {
      const xmlText = (v: string) => v.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      const file = join(root, `agent-${process.pid}.plist`)
      writeFileSync(
        file,
        `<plist version="1.0"><dict><key>Label</key><string>${label}</string><key>RunAtLoad</key><true/><key>ThrottleInterval</key><integer>15</integer><key>ProgramArguments</key><array><string>${xmlText(process.execPath)}</string><string>${xmlText(service)}</string><string>serve</string></array><key>EnvironmentVariables</key><dict><key>KOI_PREVIEW_HOME</key><string>${xmlText(root)}</string></dict></dict></plist>`,
        { flag: 'wx', mode: 0o600 },
      )
      try {
        if (!ctl('bootstrap', domain, file)) throw Error()
      } finally {
        rmSync(file)
      }
    } else if (action === 'restart' || !(await request(path, 'status').catch(() => null))) {
      if (!ctl('kickstart', ...(action === 'restart' ? ['-k'] : []), job)) throw Error()
    }
    for (let i = 0; i < 80; i++) {
      const state = await request(path, 'status').catch(() => null)
      if (state) return output({ pid: state.pid, mode: state.mode, paused: state.paused })
      await delay(100)
    }
    throw Error()
  }
  if (action === 'disconnect') {
    const alias = parsed.connection
    if (!alias) return fail(2, '--connection required')
    const matches =
      (await request(path, 'status')).spaces?.filter((s) => s.alias === alias || s.identity === alias) ?? []
    if (matches.length !== 1) return fail(matches.length ? 7 : 4, 'Expected one matching connection')
    if (!(await confirm(t('断开此空间并撤销设备凭证？', 'Disconnect this space and revoke the credential?'))))
      return fail(6, 'Confirmation required')
    const result = await request(path, 'pair', { action: 'disconnect', alias, identity: matches[0]?.identity })
    output({ disconnected: true, revocationConfirmed: result.data === true })
    if (result.data !== true) process.exitCode = 10
    return
  }
  if (
    action !== 'status' &&
    action !== 'pause' &&
    action !== 'resume' &&
    action !== 'emergency-stop' &&
    action !== 'doctor' &&
    action !== 'logs'
  )
    return fail(2, 'Invalid command. See help.')
  if (parsed.connection === '') return fail(2, 'Empty connection')
  const state = await request(path, action, parsed.connection)
  output({
    pid: state.pid,
    buildId: state.buildId,
    mode: state.mode,
    paused: state.paused,
    connections: state.spaces?.length,
    pending: state.pending,
    deliveries: state.deliveries,
    connection: parsed.connection ? state.data : undefined,
    active: state.lifecycle?.active,
    accepting: state.lifecycle?.accepting,
    draining: state.lifecycle?.draining,
    blocked: state.lifecycle?.blocked,
    unknown: state.history?.filter((r) => r.state === 'unknown').length,
    spaces: parsed.connections ? state.spaces : undefined,
    history: parsed.verbose ? state.history : undefined,
    events: state.events,
    diagnostics: state.diagnostics,
  })
}
