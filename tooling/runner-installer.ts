import { spawnSync } from 'node:child_process'
import { closeSync, constants, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, realpathSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { product } from '../packages/contracts/index.ts'

const id = `io.${product.name}.runner.development`
const name = `${product.name} Runner Development.app`
const usage = `runner-installer.ts install|update|repair SOURCE.app TEAMID --confirm ACTION:FROM:TO
runner-installer.ts restore BACKUP_ID TEAMID --confirm restore:0:TO
runner-installer.ts rollback BACKUP_ID TEAMID --confirm rollback:FROM:TO
runner-installer.ts uninstall TEAMID --confirm uninstall:FROM:0
Use 0 for absent. Obtain the Developer ID team independently. Quit GUI and unregister services first. Uninstall archives the app only.`
class Refusal extends Error {}
function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Refusal(reason)
}
function command(file: string, ...args: string[]) {
  const result = spawnSync(file, args, {
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
    maxBuffer: 8 << 20,
  })
  check(result.status === 0, `failed ${file}`)
  return result.stdout.trim()
}
const stat = (p: string) => lstatSync(p, { throwIfNoEntry: false })
function directory(p: string) {
  const s = lstatSync(p)
  check(
    s.isDirectory() && realpathSync(p) === p && s.uid === process.getuid?.() && !(s.mode & 0o022),
    'unsafe directory',
  )
}
function regular(p: string) {
  const s = lstatSync(p)
  check(s.isFile() && s.nlink === 1 && !(s.mode & 0o022), 'unsafe file')
  return s
}
function tree(p: string) {
  const s = lstatSync(p)
  check(s.isDirectory() && !(s.mode & 0o022) && realpathSync(p) === p, 'unsafe bundle')
  for (const entry of readdirSync(p, { withFileTypes: true })) {
    const child = join(p, entry.name)
    if (entry.isDirectory()) tree(child)
    else regular(child)
  }
}
export function verify(app: string, team: string, existing = false) {
  check(/^[A-Z0-9]{10}$/.test(team), 'invalid team')
  tree(app)
  const publisher = `anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "${team}"`
  command(
    '/usr/bin/codesign',
    '--verify',
    '--strict',
    '--deep',
    '--all-architectures',
    `-R=identifier "${id}" and ${publisher}`,
    app,
  )
  command('/usr/sbin/spctl', '--assess', '--type', 'execute', app)
  const contents = join(app, 'Contents')
  const plist = JSON.parse(command('/usr/bin/plutil', '-convert', 'json', '-o', '-', join(contents, 'Info.plist')))
  check(
    plist.CFBundleIdentifier === id &&
      plist.CFBundleExecutable === 'runner' &&
      plist.CFBundlePackageType === 'APPL' &&
      /^\d+\.\d+\.\d+$/.test(plist.CFBundleShortVersionString) &&
      (plist.KoiStoreSchema === 10 || (existing && plist.KoiStoreSchema === 9)) &&
      plist.KoiProtocol === 1,
    'incompatible bundle',
  )
  const build = Number(plist.CFBundleVersion)
  check(Number.isSafeInteger(build) && build > 0 && String(build) === plist.CFBundleVersion, 'invalid build')
  for (const component of ['runner', 'node', 'recover', 'keychain', 'peer', 'guard']) {
    const file = join(contents, 'MacOS', component)
    check(regular(file).mode & 0o111, 'missing executable')
    command('/usr/bin/codesign', '--verify', '--strict', '--all-architectures', `-R=${publisher}`, file)
    command('/usr/bin/lipo', file, '-verify_arch', process.arch === 'arm64' ? 'arm64' : 'x86_64')
  }
  check(
    regular(join(contents, 'Resources', `${product.name}-runner`)).mode & 0o111 &&
      regular(join(contents, 'Resources/service.mjs')).size,
    'missing service',
  )
  return build
}
function stopped(home: string) {
  check(!stat(join(home, `Library/LaunchAgents/${id}.login.plist`)), 'disable login first')
  check(
    !command('/bin/launchctl', 'list')
      .split('\n')
      .some((line) => line.includes(id)),
    'registered service',
  )
  const processes = command('/bin/ps', '-axww', '-o', 'command=')
  check(
    !processes
      .split('\n')
      .some((line) => line.includes('.app/Contents/MacOS/runner') || line.includes('/Resources/service.mjs serve')),
    'running service or GUI',
  )
}
function idle(root: string) {
  const gui = join(root, 'gui.lock')
  if (stat(gui)) regular(gui)
  for (const folder of ['desktop-workspaces', 'desktop-chat']) {
    const dir = join(root, folder)
    if (stat(dir)) {
      directory(dir)
      check(!readdirSync(dir).length, 'protected work')
    }
  }
  const file = join(root, 'desktop.sqlite')
  if (!stat(file)) return
  regular(file)
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    db.exec('PRAGMA trusted_schema=OFF')
    check(
      [9, 10].includes(Number(db.prepare('PRAGMA user_version').get()?.user_version)) &&
        db.prepare('PRAGMA quick_check').get()?.quick_check === 'ok',
      'unsupported store',
    )
    check(
      !db
        .prepare(
          "SELECT 1 FROM runs WHERE delivery IS NOT NULL OR state IS NULL OR state NOT IN ('completed','failed','cancelled') LIMIT 1",
        )
        .get(),
      'protected run',
    )
  } finally {
    db.close()
  }
}
// Darwin RENAME_SWAP and RENAME_EXCL. Never fall back to a remove-then-copy.
function move(a: string, b: string, swap: boolean) {
  command(
    '/usr/bin/python3',
    '-I',
    '-S',
    '-c',
    `import ctypes,os,sys
lib=ctypes.CDLL(None,use_errno=True)
if lib.renamex_np(os.fsencode(sys.argv[1]),os.fsencode(sys.argv[2]),int(sys.argv[3])): sys.exit(1)`,
    a,
    b,
    swap ? '2' : '4',
  )
}
// Never start the replacement against the user's store just to test its IPC.
export function probeInstalled(app: string) {
  command(
    '/usr/bin/python3',
    '-I',
    '-S',
    '-c',
    `import json, os, subprocess, sys, tempfile, time
cli = sys.argv[1]
with tempfile.TemporaryDirectory(dir='/tmp',prefix='koi-probe-') as home:
    env = dict(PATH='/usr/bin:/bin', HOME=home, KOI_PREVIEW_HOME=home)
    service = subprocess.Popen([cli,'serve'], env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(100):
            if service.poll() is not None: sys.exit(1)
            if os.path.exists(os.path.join(home,'control.sock')): break
            time.sleep(.1)
        state = json.loads(subprocess.check_output([cli,'doctor','--json'],env=env,timeout=10))
        if (state['schemaVersion'] != 1 or state['pid'] != service.pid or state['mode'] != 'ready'
            or state['accepting'] or state['connections'] or state['active'] or not state['diagnostics']): sys.exit(1)
    finally:
        if service.poll() is None: service.terminate()
        try: service.wait(timeout=5)
        except subprocess.TimeoutExpired:
            service.kill()
            service.wait()
            sys.exit(1)
    if service.returncode != 0: sys.exit(1)`,
    join(app, 'Contents/Resources', `${product.name}-runner`),
  )
}
export function runInstaller(
  args: string[],
  home = userInfo().homedir,
  platform = { verify, stopped, probeInstalled },
) {
  const [action, ...rest] = args
  check(
    action === 'install' ||
      action === 'repair' ||
      action === 'restore' ||
      action === 'update' ||
      action === 'rollback' ||
      action === 'uninstall',
    'usage',
  )
  const input = action === 'uninstall' ? '' : rest.shift()
  const [team, flag, confirmation] = rest
  check(team && /^[A-Z0-9]{10}$/.test(team) && input !== undefined && rest.length <= 3, 'usage')
  check(flag === '--confirm' && confirmation?.startsWith(`${action}:`), 'confirmation required')
  check(process.platform === 'darwin' && process.getuid?.() !== 0, 'unsupported host')
  directory(home)
  const apps = join(home, 'Applications'),
    root = join(home, `.${product.name}-development`)
  const app = join(apps, name)
  const archive = join(apps, `.${product.name}-runner-backups`)
  const fresh = action === 'install' || action === 'restore'
  const swap = action === 'repair' || action === 'update' || action === 'rollback'
  if (action === 'rollback') check(/^update-[1-9]\d*-[a-zA-Z0-9]{6}$/.test(input), 'invalid backup')
  if (action === 'restore') check(/^uninstall-0-[a-zA-Z0-9]{6}$/.test(input), 'invalid backup')
  platform.stopped(home)
  if (!stat(root)) mkdirSync(root, { mode: 0o700 })
  directory(root)
  const owner = join(root, 'owner.sqlite')
  if (stat(owner)) regular(owner)
  const lock = new DatabaseSync(owner)
  let gui: number | undefined
  try {
    try {
      lock.exec('BEGIN EXCLUSIVE')
    } catch {
      throw new Refusal('service busy')
    }
    idle(root)
    // flock is shared with the inherited open file description until our final close.
    gui = openSync(join(root, 'gui.lock'), constants.O_NOFOLLOW | constants.O_CREAT | constants.O_RDWR, 0o600)
    const claim = spawnSync(
      '/usr/bin/python3',
      ['-I', '-S', '-c', 'import fcntl; fcntl.flock(3,fcntl.LOCK_EX|fcntl.LOCK_NB)'],
      {
        stdio: ['ignore', 'ignore', 'ignore', gui],
        env: { PATH: '/usr/bin:/bin' },
      },
    )
    check(claim.status === 0, 'GUI busy or lock unavailable')
    if (!stat(apps)) mkdirSync(apps, { mode: 0o700 })
    directory(apps)
    check(Boolean(stat(app)) === !fresh, 'unexpected installation')
    const from = fresh ? 0 : platform.verify(app, team, true)
    if (!stat(archive)) mkdirSync(archive, { mode: 0o700 })
    directory(archive)
    let source = ''
    if (action === 'rollback' || action === 'restore') {
      if (action === 'rollback') check(input.startsWith(`update-${from}-`), 'wrong rollback origin')
      directory(join(archive, input))
      source = join(archive, input, name)
    } else if (action !== 'uninstall') {
      source = resolve(input)
      check(source !== app, 'use an independent source')
      check(source.endsWith('.app') && !archive.startsWith(source + '/'), 'invalid source')
    }
    const to = source ? platform.verify(source, team) : 0
    check(confirmation === `${action}:${from}:${to}`, 'confirmation mismatch')
    check(
      action === 'uninstall' || (action === 'repair' ? to === from : action === 'rollback' ? to < from : to > from),
      'invalid direction',
    )
    const stage = mkdtempSync(join(archive, `${action}-${to}-`))
    const candidate = join(stage, name)
    if (source) {
      command('/usr/bin/ditto', source, candidate)
      check(platform.verify(candidate, team) === to, 'staging mismatch')
    }
    if (from) check(platform.verify(app, team, true) === from, 'installation changed')
    idle(root)
    platform.stopped(home)
    const [a, b] = action === 'uninstall' ? ([app, candidate] as const) : ([candidate, app] as const)
    move(a, b, swap)
    try {
      if (to) check(platform.verify(app, team) === to, 'installed build mismatch')
      if (from) check(platform.verify(candidate, team, true) === from, 'backup mismatch')
      if (to) platform.probeInstalled(app)
    } catch {
      try {
        move(b, a, swap)
      } catch {
        throw new Refusal('restore failed; preserve backup directory')
      }
      throw new Refusal('verification failed; transition reversed')
    }
    return { action, from, to, backup: from ? stage.slice(archive.length + 1) : null }
  } finally {
    if (gui !== undefined) closeSync(gui)
    lock.close()
  }
}
if (import.meta.main) {
  try {
    if (process.argv[2] === '--help') console.log(usage)
    else {
      check(!process.env.KOI_PREVIEW_HOME, 'custom service home unsupported')
      console.log(JSON.stringify({ schemaVersion: 1, ...runInstaller(process.argv.slice(2)) }))
    }
  } catch (e) {
    const reason = e instanceof Refusal ? e.message : 'installation check failed'
    console.error(reason === 'usage' ? usage : reason)
    process.exitCode =
      reason === 'usage'
        ? 2
        : reason.startsWith('confirmation')
          ? 6
          : reason.includes('busy') || reason.startsWith('protected')
            ? 7
            : 1
  }
}
