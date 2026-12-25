import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { request } from '../../packages/runner-client/index.ts'
import { command } from '../../packages/runner-contracts/index.ts'
import { privatePath } from './shared.ts'

export async function desktopCli(root: string, action: string) {
  const path = join(root, 'control.sock')
  const service = process.argv[1]!
  const label = 'io.koi.runner.development.' + createHash('sha256').update(root).digest('hex').slice(0, 20)
  const domain = `gui/${process.getuid?.()}`
  const job = `${domain}/${label}`
  const ctl = (...args: string[]) => spawnSync('/bin/launchctl', args, { stdio: 'ignore', timeout: 20000 }).status === 0
  const output = (data: object) => console.log(JSON.stringify({ schemaVersion: 1, ...data }))
  if (action === 'help')
    return console.log(
      'koi Runner Development · version status start stop restart pause resume emergency-stop doctor logs open help\nPreview only. Pairing unavailable. Emergency recovery requires the GUI.',
    )
  if (action === 'open') {
    const app = join(dirname(service), '../..')
    if (spawnSync('/usr/bin/open', ['--env', `KOI_PREVIEW_HOME=${root}`, app]).status !== 0) throw Error()
    return
  }
  if (['start', 'stop', 'restart'].includes(action)) {
    if (process.platform !== 'darwin') throw Error()
    mkdirSync(root, { recursive: true, mode: 0o700 })
    await privatePath(root, true)
    const loaded = ctl('print', job)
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
        `<plist version="1.0"><dict><key>Label</key><string>${label}</string><key>RunAtLoad</key><true/><key>ProgramArguments</key><array><string>${xmlText(process.execPath)}</string><string>${xmlText(service)}</string><string>serve</string></array><key>EnvironmentVariables</key><dict><key>KOI_PREVIEW_HOME</key><string>${xmlText(root)}</string></dict></dict></plist>`,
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
  if (['connect', 'disconnect'].includes(action)) {
    process.exitCode = 9
    return console.error('Pairing unavailable in development preview.')
  }
  const parsed = command.safeParse(action)
  if (!parsed.success || parsed.data === 'tools' || parsed.data === 'recover') {
    process.exitCode = 2
    return console.error('Invalid command. See help.')
  }
  const state = await request(path, parsed.data)
  output({
    pid: state.pid,
    mode: state.mode,
    paused: state.paused,
    connections: state.spaces?.length,
    pending: state.pending,
    events: state.events,
    diagnostics: state.diagnostics,
  })
}
