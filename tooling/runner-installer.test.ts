import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { type TestContext, test } from 'vitest'
import { runInstaller, verify } from './runner-installer.ts'

const team = 'ABCDEFGHIJ'
function fixture(t: TestContext) {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'installer-'))
  t.onTestFinished(() => rmSync(home, { recursive: true, force: true }))
  const root = join(home, '.koi-development'),
    app = join(home, 'Applications/koi Runner Development.app')
  const create = (n: number) => {
    const dir = join(home, `${n}.app`)
    mkdirSync(dir)
    writeFileSync(join(dir, 'build'), String(n))
    return dir
  }
  const one = create(1),
    two = create(2)
  const build = (dir: string) => Number(readFileSync(join(dir, 'build'), 'utf8'))
  const platform = { verify: build, stopped: () => {}, probeInstalled: (_app: string) => {} }
  const run = (action: string, source: string, versions: string) =>
    runInstaller([action, ...(source ? [source] : []), team, '--confirm', `${action}:${versions}`], home, platform)
  return { home, root, app, one, two, build, platform, run, install: () => run('install', one, '0:1') }
}
const mac = { skip: process.platform !== 'darwin' }
test('real exclusive rename, swap, rollback and archive preserve originals', mac, (t) => {
  const f = fixture(t)
  f.install()
  const data = join(f.root, 'resources.json')
  writeFileSync(data, 'retained')
  assert.throws(() => f.run('update', f.one, '1:1'), /direction/)
  const { backup } = f.run('update', f.two, '1:2')
  assert.ok(backup)
  assert.equal(f.build(f.app), 2)
  f.run('rollback', backup, '2:1')
  assert.equal(f.build(f.app), 1)
  const removed = f.run('uninstall', '', '1:0')
  assert.ok(removed.backup)
  assert.equal(
    f.build(join(f.home, 'Applications/.koi-runner-backups', removed.backup, 'koi Runner Development.app')),
    1,
  )
  assert.equal(existsSync(f.app), false)
  assert.equal(readFileSync(data, 'utf8'), 'retained')
  assert.equal(f.build(f.two), 2)
})
test('failed installed validation restores previous app', mac, (t) => {
  const f = fixture(t)
  f.install()
  f.platform.verify = (p) => (p === f.app && f.build(p) === 2 ? 0 : f.build(p))
  assert.throws(() => f.run('update', f.two, '1:2'), /reversed/)
  assert.equal(f.build(f.app), 1)
})
test('busy service, unfinished runs and workspace contents block changes', mac, (t) => {
  const f = fixture(t)
  f.install()
  const remove = () => f.run('uninstall', '', '1:0')
  const lock = new DatabaseSync(join(f.root, 'owner.sqlite'))
  lock.exec('BEGIN EXCLUSIVE')
  try {
    assert.throws(remove, /busy/)
  } finally {
    lock.close()
  }
  const db = new DatabaseSync(join(f.root, 'desktop.sqlite'))
  db.exec(
    "PRAGMA user_version=9; CREATE TABLE runs(state TEXT,delivery BLOB); INSERT INTO runs(state) VALUES('unknown')",
  )
  assert.throws(remove, /protected run/)
  db.exec("UPDATE runs SET state='completed'")
  db.close()
  mkdirSync(join(f.root, 'desktop-workspaces'))
  writeFileSync(join(f.root, 'desktop-workspaces', 'patch'), 'protected')
  assert.throws(remove, /protected work/)
  assert.equal(f.build(f.app), 1)
})
test('real codesign rejects unsigned input; no confirmation or linked destination cannot install', mac, (t) => {
  const f = fixture(t)
  assert.throws(() => verify(f.one, team), /codesign/)
  assert.throws(() => runInstaller(['install', f.one, team], f.home, f.platform), /confirmation/)
  symlinkSync(f.one, join(f.home, 'Applications'))
  assert.throws(f.install, /unsafe/)
  assert.equal(f.build(f.one), 1)
})
test('GUI cannot acquire its lock during post-install verification; lock released afterward', mac, (t) => {
  const f = fixture(t)
  const probe = () =>
    spawnSync('/usr/bin/python3', [
      '-I',
      '-S',
      '-c',
      `import fcntl,sys
f=open(sys.argv[1],'r+')
try: fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
except BlockingIOError: sys.exit(7)`,
      join(f.root, 'gui.lock'),
    ]).status
  let during: number | null = null
  f.platform.verify = (p) => {
    if (p === f.app) during = probe()
    return f.build(p)
  }
  f.install()
  assert.equal(during, 7)
  assert.equal(probe(), 0)
})
test('late service check refuses switch and keeps the previous installation', mac, (t) => {
  const f = fixture(t)
  f.install()
  let checks = 0
  f.platform.stopped = () => {
    if (++checks === 2) throw Error('service restarted')
  }
  assert.throws(() => f.run('update', f.two, '1:2'), /restarted/)
  assert.equal(f.build(f.app), 1)
})

test('isolated IPC failure after update reverses the exchange', mac, (t) => {
  const f = fixture(t)
  f.install()
  let probed = 0
  f.platform.probeInstalled = (app) => {
    probed = f.build(app)
    throw Error('IPC failed')
  }
  assert.throws(() => f.run('update', f.two, '1:2'), /reversed/)
  assert.equal(probed, 2)
  assert.equal(f.build(f.app), 1)
})
test('same-build repair and reinstall from uninstall archive preserve data and undo failed probes', mac, (t) => {
  const f = fixture(t)
  f.install()
  const marker = join(f.app, 'original')
  writeFileSync(marker, 'old')
  const data = join(f.root, 'resources.json')
  writeFileSync(data, 'retained')
  assert.throws(() => f.run('repair', f.two, '1:2'), /direction/)
  assert.throws(() => f.run('repair', f.app, '1:1'), /independent/)
  f.platform.probeInstalled = () => {
    throw new Error('unhealthy')
  }
  assert.throws(() => f.run('repair', f.one, '1:1'), /reversed/)
  assert.equal(readFileSync(marker, 'utf8'), 'old')
  f.platform.probeInstalled = () => {}
  const repaired = f.run('repair', f.one, '1:1')
  assert.ok(repaired.backup)
  assert.equal(existsSync(marker), false)
  const removed = f.run('uninstall', '', '1:0')
  assert.ok(removed.backup)
  assert.throws(() => f.run('restore', String(repaired.backup), '0:1'), /invalid backup/)
  assert.throws(() => f.run('restore', String(removed.backup), '0:2'), /confirmation/)
  f.run('restore', removed.backup, '0:1')
  assert.equal(f.build(f.app), 1)
  assert.equal(readFileSync(data, 'utf8'), 'retained')
  assert.equal(
    f.build(join(f.home, 'Applications/.koi-runner-backups', removed.backup, 'koi Runner Development.app')),
    1,
  )
})
