import { realpath, rm, stat } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { profile } from '../../packages/operations/onboarding.ts'
import { ClientError, product } from '../../packages/sdk/index.ts'
import { daemon, lastReport } from './daemon.ts'
import { resolveProfile } from './discovery.ts'
import { isolationAvailable } from './engine.ts'
import { deviceClient, directory, exclusive, Local, LocalError, readCA, running, save, version } from './local.ts'
import { repository } from './repository.ts'
import { cleanup, exportRun } from './retention.ts'
import { installed, start, stop } from './service.ts'
import { endpoint } from './shared.ts'

const runner = `${product.name}-runner`
const print = (value: unknown) => console.log(JSON.stringify(value))
const help = `${runner} ${version}
  connect --url ORIGIN [--ca-cert ROOT.pem] [--workspace ID --device ID --code CODE] [--foreground | --background]
  run | start | stop | restart | status | doctor | agents | scan | renew
  approve [--agent NAME_OR_INDEX | --bot ID --profile KEY] [--trusted-host] [--allow-provider-command]
          [--project ID [--repository ALIAS --path DIR [--direct-write | --baseline REF --snapshot FILE ...]]]
  deny [--agent NAME_OR_INDEX | --bot ID --profile KEY]
  repository scan --path ROOT | repository add --alias NAME --path DIR [--direct-write]
  repository clone --from HTTPS_OR_LOCAL_GIT --alias NAME --path STORAGE_PARENT
  cleanup [--apply] | export --run ID --to FILE.tar
  pause [--minutes N] | resume | disconnect | uninstall

Interactive connect stays online in the foreground unless you choose the user service.
Noninteractive connect reports once unless --foreground or --background is set.
Pairing alone never grants execution. Use approve after connecting an Agent.
Only start, restart or confirmed background setup installs a per-user service.
Set KOI_RUNNER_HOME to a private directory for a separate installation.`
const string = { type: 'string' } as const
const flag = { type: 'boolean' } as const
const connectOptions = {
  url: string,
  'ca-cert': string,
  workspace: string,
  device: string,
  code: string,
  foreground: flag,
  background: flag,
}
function pairingOptions(input: string[]) {
  // URL-safe codes can begin with a dash. Do not treat them as flags.
  const args = [...input]
  const at = args.indexOf('--code')
  if (at >= 0 && args[at + 1]) args.splice(at, 2, `--code=${args[at + 1]}`)
  return parseArgs({ args, options: connectOptions }).values
}
async function ask(question: string, hidden = false, signal?: AbortSignal) {
  process.stderr.write(question)
  const reader = createInterface({
    input: process.stdin,
    ...(signal && { signal }),
    terminal: !!process.stdin.isTTY,
    ...(!hidden && { output: process.stderr }),
  })
  try {
    const line = await Promise.race([
      reader.question(''),
      new Promise<never>((_, reject) => reader.once('close', () => reject(new LocalError('Input required.')))),
    ])
    return line.trim()
  } finally {
    reader.close()
    if (hidden) process.stderr.write('\n')
  }
}
async function connect(local: Local, args: string[]) {
  const values = pairingOptions(args)
  const baseUrl = endpoint.shape.baseUrl.parse(values.url ?? (await ask(`${product.name} URL: `))).replace(/\/$/, '')
  if (values.foreground && values.background) throw new LocalError('Choose foreground or background.')
  const caCert = values['ca-cert'] === undefined ? undefined : await readCA(values['ca-cert'])
  let fields = values
  if (!values.workspace && !values.device && !values.code) {
    console.error(`Open ${baseUrl}/?view=settings and select Runner. Suggested name: ${hostname().split('.')[0]}`)
    const paste = (await ask('Paste the connection command (hidden): ', true)).split(/\s+/)
    if (paste.shift() !== runner || paste.shift() !== 'connect')
      throw new LocalError('Expected the Web connection command.')
    fields = pairingOptions(paste)
    if (fields['ca-cert'] !== undefined) throw new LocalError('Specify --ca-cert locally, not in pasted commands.')
    if (fields.url?.replace(/\/$/, '') !== baseUrl) throw new LocalError('Unexpected server. Check your Web settings.')
  }
  if (!fields.code) throw new LocalError('Missing one-time code.')
  const code = fields.code
  const offerService = !!(process.stdin.isTTY && process.stdout.isTTY && !values.foreground && !values.background)
  const background = await exclusive(local.file('daemon.pid'), async () => {
    await local.pair({ baseUrl, workspace: fields.workspace, deviceId: fields.device }, code, caCert)
    console.log(`Paired. Scanning this device. No local execution approved.`)
    if (values.foreground || offerService) return foreground(local, offerService)
    await daemon(local, new AbortController().signal, { once: true })
    if (!values.background)
      console.log(`Runner is not running. Use ${runner} run or ${runner} start to receive scan requests from koi.`)
    return values.background
  })
  // Hand off only after the foreground process has released daemon.pid.
  if (background) await start(local)
}
async function foreground(local: Local, offerService = false) {
  const stopFile = local.file('stop.json')
  await rm(stopFile, { force: true })
  const controller = new AbortController()
  const abort = () => controller.abort()
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, abort)
  const timer = setInterval(() => void stat(stopFile).then(abort, () => {}), 250)
  let background = false
  async function chooseService() {
    if (!offerService || controller.signal.aborted) return
    console.log('Runner online in foreground. Keep this terminal open. Ctrl+C stops it.')
    const answer = await ask('Switch to a per-user service? [Y/n] ', false, controller.signal)
    if (controller.signal.aborted) return
    if (/^y(es)?$|^$/i.test(answer)) {
      background = true
      abort()
    } else console.log('Staying in the foreground.')
  }
  try {
    await daemon(local, controller.signal, { onReady: () => void chooseService().catch(abort) })
    return background
  } finally {
    abort()
    clearInterval(timer)
    for (const sig of ['SIGINT', 'SIGTERM']) process.off(sig, abort)
  }
}
async function assignmentStatus(local: Local, lastSeen: string | undefined, count: number) {
  if (!(await local.session())) return { state: 'unpaired', hint: 'Pair this device with koi-runner connect.' }
  if (!(await running(local.file('daemon.pid'))))
    return { state: 'stopped', hint: 'Start koi-runner run and keep it open to receive assignments.' }
  if (!lastSeen)
    return { state: 'awaiting_report', hint: 'Waiting for initial scan and report. Check the Runner terminal.' }
  if (Date.now() - Date.parse(lastSeen) >= 120000)
    return { state: 'stale', hint: 'No recent report. Check the Runner terminal and network.' }
  if (!count)
    return {
      state: 'no_assignments',
      hint: 'No eligible Agent assigned. Check the active Bot and attach an Agent in Web, then wait for the next report.',
    }
  return { state: 'assigned' }
}
async function select(local: Local, last: Awaited<ReturnType<typeof lastReport>>) {
  if (!last || Date.now() - Date.parse(last.lastSeen) >= 7 * 86400000) return []
  const grants = await local.grants()
  return last.assignments.map((a, i) => ({
    ...a,
    index: i + 1,
    approved: grants.some(
      (g) =>
        g.botId === a.botId && g.profile === a.profile && g.fingerprint === a.fingerprint && g.agentId === a.agentId,
    ),
  }))
}
async function change(local: Local, args: string[], allow: boolean) {
  const { values: v } = parseArgs({
    args,
    options: {
      agent: string,
      bot: string,
      profile: string,
      project: string,
      repository: string,
      path: string,
      'direct-write': flag,
      'trusted-host': flag,
      'allow-provider-command': flag,
      baseline: string,
      snapshot: { type: 'string', multiple: true },
    },
  })
  let name = v.agent
  const assignments = await select(local, await lastReport(local))
  const interactive = !name && !v.bot && !v.profile
  if (interactive) {
    if (!assignments.length) throw new LocalError('No assigned Agents. Attach one in Web and check status.')
    print(assignments)
    name = await ask('Select Agent by name or number: ')
  }
  if (name && (v.bot || v.profile)) throw new LocalError('Choose either --agent or --bot with --profile.')
  const matches = assignments.filter((a) =>
    name
      ? a.name === name || String(a.index) === name || a.agentId === name
      : a.botId === v.bot && a.profile === v.profile,
  )
  if ((name || allow) && matches.length !== 1)
    throw new LocalError('Select one current assignment. Use agents to list them.')
  const target = matches[0]
  const bot = z.uuid().parse(target?.botId ?? v.bot)
  const key = profile.shape.key.parse(target?.profile ?? v.profile)
  if (!allow) {
    await local.change(bot, key)
    return print({ approved: false })
  }
  const selected = target!
  const { metadata: current, provider } = await resolveProfile(selected, await local.options()).catch((error) => {
    if (error instanceof Error && error.message === 'PROFILE_CHANGED')
      throw new LocalError('Profile changed or unavailable. Rescan and confirm in Web.')
    throw error
  })
  const command = provider?.settings.auth !== undefined
  if (command && !interactive && !v['allow-provider-command'])
    throw new LocalError(
      'This provider can run a local authentication command. Review it and approve interactively or use --allow-provider-command.',
    )
  const destination = provider ? ` via ${new URL(provider.settings.base_url).origin}` : ''
  const directWrite = !!v['direct-write']
  const alias = v.repository ?? (v.path ? selected.repository : undefined)
  const projectId = v.project ?? (v.path ? selected.projectId : undefined)
  if (projectId && projectId !== selected.projectId) throw new LocalError('Project does not match assignment.')
  if (
    !!alias !== !!v.path ||
    (!v.path && (directWrite || v.baseline || v.snapshot)) ||
    (v.path &&
      (!projectId ||
        alias !== selected.repository ||
        selected.mode === 'scratch' ||
        directWrite !== (selected.mode === 'checkout'))) ||
    (directWrite && (v.baseline || v.snapshot))
  )
    throw new LocalError('Check project, repository, path and direct write consent.')
  const path = v.path && (await realpath(v.path))
  const repository = (await local.repositories()).find((r) => r.alias === alias && r.path === path)
  if (directWrite && !(await isolationAvailable())) throw new LocalError('Direct write requires OS isolation.')
  if (path && (!repository || (directWrite && !repository.directWrite)))
    throw new LocalError('Path or checkout permission does not match sources.json.')
  if (projectId && (!selected.bindingId || (!path && selected.mode !== 'scratch')))
    throw new LocalError('Project requires an active binding and explicit repository path.')
  if (
    interactive &&
    !/^y(es)?$/i.test(
      await ask(
        `Approve ${JSON.stringify(selected.name ?? selected.agentId)} for ${key}${destination}${command ? ' (allow local provider authentication command)' : ''}${path ? ` at ${path}` : ''}${directWrite ? ' (direct write)' : ''}? [y/N] `,
      ),
    )
  )
    return
  await local.change(bot, key, {
    agentId: selected.agentId,
    botId: bot,
    profile: key,
    fingerprint: current.fingerprint,
    trustedHost: !!v['trusted-host'],
    ...(projectId && { projectId, bindingId: selected.bindingId!, mode: selected.mode }),
    ...(repository && { source: { ...repository, directWrite, baseline: v.baseline, snapshot: v.snapshot } }),
  })
  print({ approved: true, agentId: selected.agentId, projectId, directWrite })
}
async function main() {
  const [cmd, ...args] = process.argv.slice(2)
  if (!cmd || cmd === 'help' || cmd === '--help' || args.includes('--help')) return console.log(help)
  if (cmd === '--version' || cmd === 'version') return console.log(version)
  const local = new Local(
    await directory(resolve(process.env.KOI_RUNNER_HOME || join(homedir(), `.${product.name}`, 'runner'))),
  )
  const pid = local.file('daemon.pid')
  switch (cmd) {
    case 'repository':
      return print(await repository(local, args))
    case 'connect':
      return connect(local, args)
    case 'approve':
    case 'deny':
      return change(local, args, cmd === 'approve')
    case 'cleanup': {
      const { values } = parseArgs({ args, options: { apply: flag } })
      return print(values.apply ? await exclusive(pid, () => cleanup(local, true)) : await cleanup(local, false))
    }
    case 'export': {
      const { values } = parseArgs({ args, options: { run: string, to: string } })
      const id = z.uuid().parse(values.run),
        to = z.string().min(1).parse(values.to)
      return print(await exclusive(pid, () => exportRun(local, id, to)))
    }
    case 'pause': {
      const { values } = parseArgs({ args, options: { minutes: string } })
      const minutes = z.coerce.number().int().positive().max(525600).optional().parse(values.minutes)
      const until = minutes ? new Date(Date.now() + minutes * 60000).toISOString() : 'manual'
      await save(local.file('pause.json'), until)
      return print({ paused: until })
    }
  }
  if (args.length) throw new LocalError('Unexpected arguments.')
  switch (cmd) {
    case 'run':
      return exclusive(pid, () => foreground(local))
    case 'start':
    case 'restart':
      return start(local)
    case 'stop':
      return stop(local)
    case 'uninstall':
    case 'disconnect': {
      await stop(local, true)
      await exclusive(pid, () => local.disconnect())
      return console.log(
        'Disconnected locally. Workspaces retained. Revoke the device in Web. Remove the binary with its installer.',
      )
    }
    case 'renew':
      return exclusive(pid, async () => {
        const device = await local.connected()
        const next = await local.renew(device, deviceClient(device))
        print({ validUntil: next.validUntil })
      })
    case 'resume':
      await rm(local.file('pause.json'), { force: true })
      return print({ paused: null })
    case 'scan':
      return print(await local.scan())
    case 'agents': {
      const last = await lastReport(local)
      const agents = await select(local, last)
      return print({
        ...(await assignmentStatus(local, last?.lastSeen, agents.length)),
        lastSeen: last?.lastSeen,
        approved: agents.some((a) => a.approved),
        inventory: (await local.inventory()) ?? null,
        agents,
      })
    }
    case 'doctor':
    case 'status': {
      const current = await local.session()
      const last = await lastReport(local)
      print({
        version,
        platform: process.platform,
        arch: process.arch,
        service: await installed(local),
        running: await running(pid),
        paired: !!current,
        customCA: !!current?.caCert,
        deviceId: current?.deviceId,
        validUntil: current?.validUntil,
        paused: await local.paused(),
        lastSeen: last?.lastSeen,
        remotePaused: last?.paused,
        scannedAt: (await local.inventory())?.scannedAt,
        isolated: cmd === 'doctor' ? await isolationAvailable() : last?.isolated,
        grants: (await local.grants()).length,
      })
      return
    }
    default:
      throw new LocalError(`Unknown command. Run ${runner} --help.`)
  }
}
await main().catch((error) => {
  console.error(
    error instanceof LocalError
      ? error.message
      : error instanceof ClientError
        ? `Server refused request (${error.status}). Check the pairing code or reconnect.`
        : error instanceof z.ZodError
          ? `Invalid Runner data (${error.issues[0]?.path.join('.')}).`
          : `Runner command failed. Check flags, private files and connectivity. Use ${runner} --help.`,
  )
  process.exitCode = 1
})
