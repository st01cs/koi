import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { runProcess } from '../apps/runner/adapters.ts'
import { openStore } from '../apps/runner/desktop-store.ts'

const [, , target, id] = process.argv
assert.equal(process.platform, 'darwin')
assert(target)
if (id) {
  const db = openStore(target)
  const run = (key: string, script: string) =>
    runProcess(
      { binary: '/bin/sh', args: ['-c', script], env: { PATH: '/bin:/usr/bin' } },
      target,
      'payload',
      new AbortController().signal,
      [],
      undefined,
      undefined,
      undefined,
      (pid) => db.trackGroup(key, pid),
    )
  const first = randomUUID()
  db.beginRun(first)
  assert.equal(await run(first, `test "$(cat)" = payload && printf '{"summary":"ready"}'`), 'ready')
  db.finishRun(first, 'completed')
  await assert.rejects(run(first, 'touch unexpected'))
  assert(!existsSync(join(target, 'unexpected')))
  db.beginRun(id)
  await run(id, 'cat >/dev/null; sleep 20 & touch ready; wait')
  assert.fail('service should have been stopped')
} else {
  const root = mkdtempSync('/tmp/koi-guard-')
  const key = randomUUID()
  const owner = spawn(
    resolve(target, 'Contents/MacOS/node'),
    ['--import', 'tsx', 'tooling/runner-guard.ts', root, key],
    { stdio: 'inherit' },
  )
  const exited = once(owner, 'exit')
  try {
    for (let i = 0; i < 200 && !existsSync(join(root, 'ready')) && owner.exitCode === null; i++) await delay(50)
    assert(existsSync(join(root, 'ready')))
    const db = openStore(root)
    try {
      assert.equal(db.history()[0]?.state, 'active')
      owner.kill('SIGKILL')
      await exited
      db.recoverRuns()
      assert.throws(() => db.beginRun(randomUUID()), /BUSY/)
      for (let i = 0; i < 100 && db.history()[0]?.state === 'unknown'; i++) {
        db.inspectGroups()
        await delay(50)
      }
      assert.equal(db.history()[0]?.state, 'interrupted')
      assert.equal(db.beginRun(key), false)
      assert(db.beginRun(randomUUID()))
      console.log('PASS prompt integrity, stale gate, owner crash, process group gone, no replay, next slot available')
    } finally {
      db.close()
    }
  } finally {
    if (owner.exitCode === null && !owner.signalCode) owner.kill('SIGKILL')
    rmSync(root, { recursive: true, force: true })
  }
}
