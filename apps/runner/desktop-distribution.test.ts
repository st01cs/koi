import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { createDistribution } from './desktop-distribution.ts'
import { openStore } from './desktop-store.ts'

function fixture() {
  const root = mkdtempSync('/tmp/koi-d13-')
  const store = openStore(root)
  onTestFinished(() => {
    store.close()
    rmSync(root, { recursive: true })
  })
  const appPath = join(root, 'Runner.app'),
    legacyRoot = join(root, 'legacy')
  const contents = join(appPath, 'Contents')
  for (const name of ['MacOS', 'Resources']) mkdirSync(join(contents, name), { recursive: true })
  for (const name of [
    'MacOS/runner',
    'MacOS/node',
    'MacOS/peer',
    'MacOS/guard',
    'MacOS/keychain',
    'MacOS/recover',
    'Resources/service.mjs',
    'Resources/koi-runner',
  ])
    writeFileSync(join(contents, name), 'fixture', { mode: 0o700 })
  writeFileSync(
    join(contents, 'Info.plist'),
    '<plist><dict><key>CFBundleIdentifier</key><string>io.koi.runner.development</string><key>CFBundleVersion</key><string>3</string><key>CFBundleShortVersionString</key><string>0.0.3</string></dict></plist>',
  )
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  function pack(action: string, build: number, overrides: Record<string, unknown> = {}) {
    const archive = Buffer.from('synthetic package')
    const payload = JSON.stringify({
      id: 'io.koi.runner.development',
      platform: 'darwin',
      arch: process.arch,
      channel: 'development',
      schema: 10,
      protocol: 1,
      safe: true,
      build,
      sha256: createHash('sha256').update(archive).digest('hex'),
      bytes: archive.length,
      ...overrides,
    })
    writeFileSync(
      join(root, `distribution-${action}.json`),
      JSON.stringify({ payload, signature: sign(null, Buffer.from(payload), privateKey).toString('base64') }),
    )
    writeFileSync(join(root, `distribution-${action}.zip`), archive)
  }
  const options = { appPath, legacyRoot, store }
  const call = createDistribution(root, { ...options, publisher: publicKey, previousBuild: 2 })
  return { root, store, options, call, pack }
}
it('refreshes real bundle and store inventory without exposing identifiers or changing jobs', async () => {
  const { store, call, options } = fixture()
  expect(await call({ action: 'status' })).toMatchObject({
    planningOnly: true,
    info: { version: '0.0.3', build: 3, missing: [], temporary: true, active: 0, connections: 0 },
  })
  const id = randomUUID()
  store.beginRun(id)
  const result = await call({ action: 'disconnect' })
  expect(result).toMatchObject({ info: { active: 1 }, blockers: ['busy', 'handoff'] })
  expect(JSON.stringify(result)).not.toContain(id)
  expect(store.history()[0]?.state).toBe('active')
  store.recoverRuns()
  expect(await call({ action: 'service' })).toMatchObject({ blockers: ['unknown', 'handoff'] })
  rmSync(join(options.appPath, 'Contents/MacOS/node'))
  expect(await call({ action: 'status' })).toMatchObject({ info: { missing: ['MacOS/node'] } })
})
it('does not trust caller-supplied paths, publisher assertions or unsigned packages', async () => {
  const { root, options, pack, call } = fixture()
  pack('update', 4)
  expect(await createDistribution(root, options)({ action: 'update' })).toMatchObject({
    blockers: expect.arrayContaining(['signature']),
    verifiedBuild: null,
  })
  expect(await call({ action: 'update', signed: true, path: root })).toEqual({ error: 'invalid' })
  expect(await call({ action: 'confirm' })).toEqual({ error: 'invalid' })
  const path = join(root, 'distribution-update.json')
  writeFileSync(path, readFileSync(path, 'utf8').replace('development', 'production'))
  expect(await call({ action: 'update' })).toMatchObject({ blockers: expect.arrayContaining(['signature']) })
})
it('checks the staged bytes without installing and rejects links or corruption', async () => {
  const { root, call, pack } = fixture()
  pack('update', 4)
  expect(await call({ action: 'update' })).toMatchObject({
    planningOnly: true,
    verifiedBuild: 4,
    info: { build: 3 },
    blockers: ['handoff', 'temporary'],
  })
  const file = join(root, 'distribution-update.zip')
  writeFileSync(file, 'Synthetic package')
  expect(await call({ action: 'update' })).toMatchObject({
    verifiedBuild: null,
    blockers: expect.arrayContaining(['integrity']),
  })
  rmSync(file)
  symlinkSync(join(root, 'distribution-update.json'), file)
  expect(await call({ action: 'update' })).toMatchObject({
    verifiedBuild: null,
    blockers: expect.arrayContaining(['unavailable']),
  })
})
it('requires the known previous build and matching data, architecture and protocol', async () => {
  const { call, pack } = fixture()
  for (const override of [{ build: 1 }, { schema: 2 }, { arch: 'unknown' }, { protocol: 2 }, { safe: false }]) {
    pack('rollback', 2, override)
    expect(await call({ action: 'rollback' })).toMatchObject({
      verifiedBuild: null,
      blockers: expect.arrayContaining(['incompatible']),
    })
  }
  pack('rollback', 2)
  expect(await call({ action: 'rollback' })).toMatchObject({ verifiedBuild: 2, info: { build: 3 } })
  pack('repair', 3)
  expect(await call({ action: 'repair' })).toMatchObject({ verifiedBuild: 3 })
})
it('only reports legacy file presence and never changes identity or originals', async () => {
  const { options, call } = fixture()
  mkdirSync(options.legacyRoot)
  const path = join(options.legacyRoot, 'session.json')
  writeFileSync(path, 'synthetic-private')
  const result = await call({ action: 'takeover' })
  expect(result).toMatchObject({ info: { legacy: 'session' }, blockers: ['handoff', 'legacy'] })
  expect(JSON.stringify(result)).not.toContain('synthetic-private')
  expect(await call({ action: 'resetIdentity' })).toMatchObject({ blockers: ['handoff', 'authentication'] })
  expect(await call({ action: 'cleanup' })).toMatchObject({ blockers: ['handoff', 'protected'] })
  expect(readFileSync(path, 'utf8')).toBe('synthetic-private')
})
