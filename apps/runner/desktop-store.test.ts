import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { type DesktopConnection, newSecretRef, openStore } from './desktop-store.ts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'koi-store-'))
  const row: DesktopConnection = {
    baseUrl: 'https://example.invalid:8443/koi',
    workspace: randomUUID(),
    deviceId: randomUUID(),
    ownerId: randomUUID(),
    alias: 'test',
    purpose: 'personal',
    secretRef: newSecretRef(),
  }
  return { root, file: join(root, 'desktop.sqlite'), row }
}

test('restart keeps pause and independent service identities; stale retries cannot undo disconnect', ({
  onTestFinished,
}) => {
  const { root, row } = fixture()
  onTestFinished(() => rmSync(root, { recursive: true }))
  const other = { ...row, baseUrl: 'https://other.invalid', secretRef: newSecretRef() }
  const store = openStore(root)
  expect(store.paused()).toBe(false)
  store.setPaused(true)
  store.saveConnection(row)
  store.saveConnection(other)
  store.pauseConnection(row, true)
  expect(store.connectionPaused(other)).toBe(false)
  expect(() => store.saveConnection({ ...row, workspace: randomUUID() })).toThrow()
  store.close()
  const next = openStore(root)
  expect(next.paused()).toBe(true)
  expect(next.connections()).toEqual([row, other])
  expect(next.connectionPaused(row)).toBe(true)
  const fresh = newSecretRef()
  next.rotateSecret(row.secretRef, fresh)
  next.removeConnection(row.secretRef)
  expect(next.connections()).toEqual([{ ...row, secretRef: fresh }, other])
  expect(() => next.rotateSecret(fresh, row.secretRef)).toThrow('STALE_CONNECTION')
  next.removeConnection(fresh)
  next.removeConnection(fresh)
  next.close()
  const reopened = openStore(root)
  expect(() => reopened.saveConnection(row)).toThrow('STALE_CONNECTION')
  expect(reopened.connections()).toEqual([other])
  reopened.close()
})

test('rejects credentials and unsafe permissions', ({ onTestFinished }) => {
  const { root, row, file } = fixture()
  onTestFinished(() => rmSync(root, { recursive: true }))
  const store = openStore(root)
  for (const input of [
    { credential: 'synthetic-secret' },
    { secretRef: 'synthetic-secret' },
    { baseUrl: 'https://synthetic-secret@example.invalid' },
    { baseUrl: 'https://example.invalid/?token=synthetic-secret' },
  ]) {
    expect(() => store.saveConnection({ ...row, ...input })).toThrow('INVALID_CONNECTION')
  }
  store.close()
  expect(readFileSync(file).includes('synthetic-secret')).toBe(false)
  chmodSync(file, 0o644)
  expect(() => openStore(root)).toThrow('UNSAFE_PERMISSIONS')
})

test('recovers interrupted upgrade, backs up the old identity and refuses downgrade', ({ onTestFinished }) => {
  const { root, file, row } = fixture()
  onTestFinished(() => rmSync(root, { recursive: true }))
  const store = openStore(root)
  store.saveConnection(row)
  store.setPaused(true)
  store.close()
  const crash = spawnSync(process.execPath, [
    '--input-type=module',
    '-e',
    `
    import {DatabaseSync} from 'node:sqlite'
    const db=new DatabaseSync(process.argv[1])
    db.exec('DROP TABLE trustedRoots; DROP TRIGGER protectDelivery; DROP TABLE engineAccounts; DROP TABLE pausedConnections; DROP TABLE runs; ALTER TABLE settings DROP COLUMN policy; DROP TRIGGER disconnect; DROP TRIGGER rotate; DROP TABLE revoked; PRAGMA user_version=1; BEGIN IMMEDIATE; DELETE FROM connections; CREATE TABLE revoked(bad INTEGER); PRAGMA user_version=2;')
    process.kill(process.pid,'SIGKILL')`,
    file,
  ])
  expect(crash.signal).toBe('SIGKILL')
  const recovered = openStore(root)
  expect(recovered.connections()).toEqual([row])
  expect(recovered.paused()).toBe(true)
  recovered.removeConnection(row.secretRef)
  recovered.close()
  const backup = new DatabaseSync(`${file}.v1.bak`, { readOnly: true })
  expect(backup.prepare('SELECT deviceId FROM connections').get()?.deviceId).toBe(row.deviceId)
  backup.close()
  const future = new DatabaseSync(file)
  future.exec('PRAGMA user_version=99')
  future.close()
  const before = readFileSync(file)
  expect(() => openStore(root)).toThrow('UNSUPPORTED_STORE_VERSION')
  expect(readFileSync(file).equals(before)).toBe(true)
})

test('terminal refusal preserves ciphertext and rejects mismatched disposal across restart', ({ onTestFinished }) => {
  const { root, row } = fixture()
  let store = openStore(root)
  onTestFinished(() => {
    store.close()
    rmSync(root, { recursive: true })
  })
  store.saveConnection(row)
  for (const outcome of ['failed', 'expired', 'detached'] as const) {
    const id = randomUUID()
    store.beginRun(id)
    store.finishRun(id, 'completed', { destination: row.secretRef, body: Buffer.from('synthetic') })
    if (outcome === 'detached') store.removeConnection(row.secretRef)
    else store.settle(row.secretRef, id, outcome)
    store.close()
    store = openStore(root)
    expect(store.waiting(row.secretRef)?.held).toBe(true)
    store.settle(row.secretRef, id, 'passed')
    expect(store.history()[0]?.receipt).toBe(outcome)
    expect(() => store.discardHeld(id, 'waiting')).toThrow('STALE_RESULT')
    expect(store.pendingResults()).toBe(1)
    store.discardHeld(id, outcome)
    expect(store.pendingResults()).toBe(0)
    expect(store.history()[0]?.receipt).toBe('discarded')
    expect(store.beginRun(id)).toBe(false)
  }
})
