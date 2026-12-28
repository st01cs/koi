import { mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync, mkdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import type { Accounts } from './desktop-accounts.ts'
import { desktopCatalog } from './desktop-catalog.ts'
import { describeTools } from './desktop-runtime-tools.ts'

it('AC-DESK-13 persists independent installs and bindings, rejects changes until explicit repair', async ({
  onTestFinished,
}) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'koi-tools-')))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const accounts = {
    list: () => [{ engine: 'codex', name: 'test', id: 'account', accountId: 'test' }],
  } as unknown as Accounts
  const dir = join(root, 'other bin')
  mkdirSync(dir)
  const path = join(root, 'codex'),
    second = join(dir, 'codex')
  for (const tool of [path, second]) writeFileSync(tool, '#!/bin/sh\necho 1.2.3\n', { mode: 0o700 })
  const call = desktopCatalog(root, [], accounts)
  expect((await call({ action: 'addTool', path: 'relative' })).catalog.problem).toBe('invalid')
  const { fingerprint } = (await call({ action: 'addTool', path })).ready[0]!
  expect((await call({ action: 'addTool', path: dir })).ready).toHaveLength(2)
  await call({ action: 'preferTool', path, fingerprint })
  await call({ action: 'bindTool', path: second, id: 'account' })
  const restart = desktopCatalog(root, [], accounts)
  const { ready, bindings, defaults } = await restart()
  expect(defaults.codex).toBe(path)
  expect(statSync(join(root, 'desktop-tools.json')).mode & 0o777).toBe(0o600)
  const profiles = await describeTools(accounts, ready, bindings, defaults)
  expect(profiles.filter((t) => t.account).map((t) => t.pin.path)).toEqual([second])
  writeFileSync(path, '#!/bin/sh\necho 2.3.4\n')
  const stale = await restart({ action: 'checkTool', path, fingerprint })
  expect(stale.catalog.problem).toBe('changed')
  expect(stale.ready).toHaveLength(1)
  const next = stale.catalog.items[0]!.fingerprint
  expect((await restart({ action: 'repairTool', path, replacement: path, fingerprint: next })).ready).toHaveLength(2)
  const destination = join(root, 'new')
  mkdirSync(destination)
  const moved = join(destination, 'codex')
  renameSync(path, moved)
  expect((await restart()).catalog.items[0]?.state).toBe('missing')
  expect((await restart({ action: 'repairTool', path, replacement: moved, fingerprint: next })).defaults.codex).toBe(
    moved,
  )
  await restart({ action: 'removeTool', path: dir })
  expect((await restart()).ready.map((t) => t.path)).toEqual([moved])
})
it.runIf(process.platform === 'darwin')(
  'AC-DESK-14 checks only a confirmed version with explicitly selected Node offline',
  async ({ onTestFinished }) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'koi-probe-')))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    const path = join(root, 'codex')
    writeFileSync(
      path,
      `#!/usr/bin/env node
 if(process.argv[2]==='--version'&&!process.env.CODEX_API_KEY) console.log('codex 3.2.1')`,
      { mode: 0o700 },
    )
    const call = desktopCatalog(root, [root])
    const { fingerprint } = (await call()).ready[0]!
    const node = await call({ action: 'setRuntime', path, fingerprint, runtime: process.execPath })
    expect(node.ready[0]?.runtime).toBe(process.execPath)
    const check = { action: 'checkTool', path, fingerprint: node.ready[0]!.fingerprint }
    expect((await call(check, true)).catalog.problem).toBe('busy')
    expect((await call(check)).catalog.items[0]?.version).toBe('3.2.1')
  },
)
it.runIf(process.platform === 'darwin')(
  'AC-DESK-13 blocks an incompatible installation across restart',
  async ({ onTestFinished }) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'koi-incompatible-')))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    const path = join(root, 'claude')
    writeFileSync(path, '#!/bin/sh\necho invalid\n', { mode: 0o700 })
    const call = desktopCatalog(root, [root])
    const { fingerprint } = (await call()).ready[0]!
    expect((await call({ action: 'checkTool', path, fingerprint })).catalog.problem).toBe('incompatible')
    const snapshot = await desktopCatalog(root, [root])()
    expect(snapshot.ready).toEqual([])
    expect(snapshot.catalog.items[0]?.state).toBe('failed')
  },
)
