import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { isSea } from 'node:sea'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { product } from '../../packages/contracts/index.ts'
import { type Local, LocalError, running, save } from './local.ts'

const exec = promisify(execFile)
const name = `${product.name}-runner`
const mac = process.platform === 'darwin'
const label = `io.${product.name}.runner`
const domain = `gui/${process.getuid?.()}`
const unit = `${name}.service`
const config = () =>
  mac
    ? join(homedir(), 'Library/LaunchAgents', `${label}.plist`)
    : join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'systemd/user', unit)
const marker = (home: string) => `Managed by ${name} ${createHash('sha256').update(home).digest('hex')}`

export function definition(platform: string, home: string, command: string[]) {
  if ([home, ...command].some((s) => /[\p{Cc}]/u.test(s))) throw new LocalError('Unsafe service path.')
  const args = [...command, 'run']
  if (platform === 'darwin') {
    const xml = (s: string) =>
      `<string>${s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</string>`
    return `<?xml version="1.0" encoding="UTF-8"?>
<!-- ${marker(home)} -->
<plist version="1.0"><dict>
<key>Label</key>${xml(label)}
<key>ProgramArguments</key><array>${args.map(xml).join('')}</array>
<key>EnvironmentVariables</key><dict><key>KOI_RUNNER_HOME</key>${xml(home)}</dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
</dict></plist>\n`
  }
  if (platform !== 'linux') throw new LocalError('Use foreground mode on this platform.')
  const quote = (s: string) => JSON.stringify(s.replaceAll('%', '%%'))
  return `# ${marker(home)}
[Unit]
Description=${name}
[Service]
Environment=${quote(`KOI_RUNNER_HOME=${home}`)}
ExecStart=:${args.map(quote).join(' ')}
Restart=on-failure
RestartSec=10
UMask=0077
[Install]
WantedBy=default.target\n`
}
export async function installed(local: Local) {
  try {
    return (await readFile(config(), 'utf8')).includes(marker(local.home))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return false
  }
}
const launch = (...args: string[]) => exec('/bin/launchctl', args, { timeout: 30000 })
const system = (...args: string[]) => exec('/usr/bin/systemctl', ['--user', ...args], { timeout: 30000 })
export async function stop(local: Local, remove = false) {
  const managed = await installed(local)
  if (managed) {
    if (mac) {
      if (
        await launch('print', `${domain}/${label}`).then(
          () => true,
          () => false,
        )
      )
        await launch('bootout', `${domain}/${label}`)
    } else if (remove) await system('disable', '--now', unit)
    else await system('stop', unit)
  }
  if (await running(local.file('daemon.pid'))) {
    await save(local.file('stop.json'), true)
    for (let i = 0; i < 150 && (await running(local.file('daemon.pid'))); i++) await delay(100)
    if (await running(local.file('daemon.pid'))) throw new LocalError('Stop not confirmed. Check status.')
  }
  if (remove && managed) {
    await rm(config())
    if (!mac) await system('daemon-reload')
  }
}
export async function start(local: Local) {
  await local.connected()
  const file = config()
  const command = [process.execPath]
  if (!isSea()) {
    const entry = resolve(process.argv[1]!)
    if (entry.endsWith('.ts')) command.push('--import', import.meta.resolve('tsx'))
    command.push(entry)
  }
  const contents = definition(process.platform, local.home, command)
  if (await installed(local)) {
    await stop(local)
    const tmp = `${file}.${randomUUID()}`
    await writeFile(tmp, contents, { mode: 0o600, flag: 'wx' })
    await rename(tmp, file)
  } else {
    if (await running(local.file('daemon.pid'))) throw new LocalError('Stop foreground Runner first.')
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    await writeFile(file, contents, { mode: 0o600, flag: 'wx' })
  }
  if (mac) await launch('bootstrap', domain, file)
  else {
    await system('daemon-reload')
    await system('enable', '--now', unit)
  }
}
